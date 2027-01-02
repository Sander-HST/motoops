import "reflect-metadata";
import {
  CanActivate,
  BadRequestException,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Module,
  MiddlewareConsumer,
  NestMiddleware,
  NestModule,
  OnApplicationShutdown,
  ParseUUIDPipe,
  RequestMethod,
  SetMetadata,
  ServiceUnavailableException,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { APP_GUARD, APP_PIPE, Reflector } from "@nestjs/core";
import { ApolloDriver, type ApolloDriverConfig } from "@nestjs/apollo";
import { unwrapResolverError } from "@apollo/server/errors";
import {
  Args,
  Context,
  Field,
  GqlExecutionContext,
  GraphQLModule,
  ID,
  Int,
  InputType,
  Mutation,
  ObjectType,
  Query,
  Resolver,
} from "@nestjs/graphql";
import type { NextFunction, Request, Response } from "express";
import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateIf,
} from "class-validator";
import DataLoader from "dataloader";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  GraphQLError,
  type GraphQLFormattedError,
  type ValidationContext,
  type ValidationRule,
  type GraphQLSchema,
} from "graphql";
import pg from "pg";
import {
  adaptDrizzleDatabase,
  createConfiguredDatabase,
  DatabaseUnavailableError,
  normalizeTimestamp,
  parseDatabaseConfig,
  type DatabaseAdapter,
} from "./db/adapter.js";
import {
  encodePaginationCursor,
  forPrincipal,
  MAX_PAGE_SIZE,
  type Principal,
  validatePagination,
} from "./db/store.js";
import { calculateMaintenanceDue, MAX_INTERVAL_MONTHS } from "./maintenance.js";
import { MutationBoundary } from "./mutations.js";
import {
  createCognitoAuthenticator,
  isLocalMock,
  validateAuthConfig,
} from "./auth.js";
export { validateAuthConfig } from "./auth.js";

type MotorcycleRow = Record<string, unknown>;
type PaginationInput = {
  limit?: number | null;
  cursor?: string | null;
};

function validatedPagination(
  pagination: PaginationInput | undefined,
  cursorLength: 2 | 3,
) {
  try {
    validatePagination(pagination, cursorLength);
    return pagination;
  } catch {
    throw new BadRequestException();
  }
}

type ApiContext = {
  req: AuthenticatedRequest;
  principal?: Principal;
  motorcycleLoader?: DataLoader<string, MotorcycleRow | null>;
};

type AuthenticatedRequest = Request & {
  authenticatedPrincipal?: Principal;
};

function isLambdaExecution() {
  return Boolean(
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.AWS_LAMBDA_RUNTIME_API ||
    process.env.AWS_EXECUTION_ENV?.startsWith("AWS_Lambda"),
  );
}

function isProductionHttpRuntime() {
  return (
    process.env.NODE_ENV === "production" ||
    isLambdaExecution() ||
    (process.env.AUTH_MODE === "cognito" && process.env.DB_MODE === "data-api")
  );
}

const Public = () => SetMetadata("public", true);

@Injectable()
export class Database implements OnApplicationShutdown {
  readonly pool?: pg.Pool;
  readonly adapter: DatabaseAdapter;
  private readonly closeConfiguredDatabase: () => Promise<void>;

  constructor() {
    const config = parseDatabaseConfig(process.env);
    if (config.mode === "data-api") {
      if (process.env.AUTH_MODE !== "cognito") {
        throw new Error(
          "Data API is available to the migration runner and adapter tests only",
        );
      }
      const configured = createConfiguredDatabase(process.env);
      this.adapter = configured.adapter;
      this.closeConfiguredDatabase = configured.close;
    } else {
      this.pool = new pg.Pool({
        connectionString: config.url,
        connectionTimeoutMillis: 2000,
      });
      const db = drizzle(this.pool);
      this.adapter = adaptDrizzleDatabase(db);
      this.closeConfiguredDatabase = async () => {
        await this.pool?.end();
      };
    }
  }

  async onApplicationShutdown() {
    await this.closeConfiguredDatabase();
  }
}

@Injectable()
export class AuthService {
  private cognito?: ReturnType<typeof createCognitoAuthenticator>;
  constructor(private readonly database: Database) {}

  async authenticate(req: Request): Promise<Principal> {
    if (process.env.AUTH_MODE === "cognito") {
      const config = validateAuthConfig(process.env);
      if (!config) throw new UnauthorizedException();
      this.cognito ??= createCognitoAuthenticator(
        config,
        this.database.adapter,
      );
      return this.cognito(req.headers.authorization);
    }
    if (!isLocalMock(process.env)) {
      throw new UnauthorizedException();
    }
    const subject = req.headers["x-dev-user"];
    if (typeof subject !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(subject)) {
      throw new UnauthorizedException();
    }
    const pool = this.database.pool;
    if (!pool) throw new UnauthorizedException();
    const result = await pool.query<{ id: string }>(
      `insert into users (subject) values ($1)
       on conflict (subject) do update set subject = excluded.subject
       returning id`,
      [`development:${subject}`],
    );
    return { userId: result.rows[0].id };
  }
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly auth: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(execution: ExecutionContext) {
    if (
      this.reflector.getAllAndOverride<boolean>("public", [
        execution.getHandler(),
        execution.getClass(),
      ])
    ) {
      return true;
    }
    if (execution.getType<string>() !== "graphql") {
      throw new UnauthorizedException();
    }
    const context =
      GqlExecutionContext.create(execution).getContext<ApiContext>();
    context.principal ??=
      context.req.authenticatedPrincipal ??
      (await this.auth.authenticate(context.req));
    return true;
  }
}

@Injectable()
class GraphQLHttpBoundaryMiddleware implements NestMiddleware {
  constructor(private readonly auth: AuthService) {}

  use(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    if (!isProductionHttpRuntime()) {
      next();
      return;
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST, OPTIONS");
      res.status(405).json({
        errors: [
          {
            message: "Method not allowed",
            extensions: { code: "METHOD_NOT_ALLOWED" },
          },
        ],
      });
      return;
    }
    void this.auth.authenticate(req).then(
      (principal) => {
        req.authenticatedPrincipal = principal;
        next();
      },
      (error: unknown) => {
        if (error instanceof UnauthorizedException) {
          res.status(401).json({
            errors: [
              {
                message: "Authentication required",
                extensions: { code: "UNAUTHENTICATED" },
              },
            ],
          });
          return;
        }
        res.status(503).json({
          errors: [
            {
              message: "Service temporarily unavailable",
              extensions: { code: "SERVICE_UNAVAILABLE", retryable: true },
            },
          ],
        });
      },
    );
  }
}

@Injectable()
export class MotorcyclesService {
  constructor(private readonly database: Database) {}

  list(
    principal: Principal,
    includeArchived = false,
    pagination?: PaginationInput,
  ) {
    pagination = validatedPagination(pagination, 2);
    return forPrincipal(this.database.adapter, principal)
      .listMotorcycles(includeArchived, pagination)
      .then((records) => records.map(motorcycleResult));
  }

  get(principal: Principal, id: string) {
    return forPrincipal(this.database.adapter, principal)
      .get("motorcycles", id)
      .then((record) => (record ? motorcycleResult(record) : null));
  }

  create(
    principal: Principal,
    name: string,
    vin?: string | null,
    key?: string | null,
  ) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "createMotorcycle",
      key,
      { name, vin },
      async (db, input) =>
        motorcycleResult(
          await forPrincipal(db, principal).create("motorcycles", input),
        ),
    );
  }

  update(
    principal: Principal,
    id: string,
    input: UpdateMotorcycleInput,
    key?: string | null,
  ) {
    if (!input || Object.values(input).every((value) => value === undefined)) {
      throw new BadRequestException();
    }
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "updateMotorcycle",
      key,
      { id, input },
      async (db, value) => {
        const record = await forPrincipal(db, principal).update(
          "motorcycles",
          value.id,
          value.input,
        );
        return record ? motorcycleResult(record) : null;
      },
    );
  }

  archive(principal: Principal, id: string, key?: string | null) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "archiveMotorcycle",
      key,
      { id },
      async (db, value) => {
        const record = await forPrincipal(db, principal).archiveMotorcycle(
          value.id,
          true,
        );
        return record ? motorcycleResult(record) : null;
      },
    );
  }

  restore(principal: Principal, id: string, key?: string | null) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "restoreMotorcycle",
      key,
      { id },
      async (db, value) => {
        const record = await forPrincipal(db, principal).archiveMotorcycle(
          value.id,
          false,
        );
        return record ? motorcycleResult(record) : null;
      },
    );
  }

  delete(principal: Principal, id: string, key?: string | null) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "deleteMotorcycle",
      key,
      { id },
      (db, value) =>
        forPrincipal(db, principal).delete("motorcycles", value.id),
    );
  }
}

@Injectable()
export class OdometerService {
  constructor(private readonly database: Database) {}

  async history(
    principal: Principal,
    motorcycleId: string,
    pagination?: PaginationInput,
  ) {
    pagination = validatedPagination(pagination, 3);
    const readings = await forPrincipal(
      this.database.adapter,
      principal,
    ).odometerHistory(motorcycleId, pagination);
    return readings.map(odometerResult);
  }

  add(
    principal: Principal,
    input: CreateOdometerReadingInput,
    key?: string | null,
  ) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "addOdometerReading",
      key,
      input,
      async (db, value) => {
        const reading = await forPrincipal(db, principal).addOdometerReading(
          value,
        );
        return reading ? odometerResult(reading) : null;
      },
    );
  }

  correct(
    principal: Principal,
    input: CorrectOdometerReadingInput,
    key?: string | null,
  ) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "correctOdometerReading",
      key,
      input,
      async (db, value) => {
        const reading = await forPrincipal(
          db,
          principal,
        ).correctOdometerReading(value);
        return reading ? odometerResult(reading) : null;
      },
    );
  }
}

@Injectable()
export class MaintenanceService {
  constructor(private readonly database: Database) {}

  async listRules(principal: Principal, pagination?: PaginationInput) {
    pagination = validatedPagination(pagination, 2);
    const records = await forPrincipal(this.database.adapter, principal).list(
      "maintenanceTemplates",
      pagination,
    );
    return records.map(maintenanceTemplateResult);
  }

  createRule(
    principal: Principal,
    input: MaintenanceRuleInput,
    key?: string | null,
  ) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "createMaintenanceTemplate",
      key,
      input,
      async (db, value) =>
        maintenanceTemplateResult(
          await forPrincipal(db, principal).create(
            "maintenanceTemplates",
            value,
          ),
        ),
    );
  }

  updateRule(
    principal: Principal,
    id: string,
    input: UpdateMaintenanceRuleInput,
    key?: string | null,
  ) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "updateMaintenanceTemplate",
      key,
      { id, input },
      async (db, value) => {
        const store = forPrincipal(db, principal);
        const existing = await store.get("maintenanceTemplates", value.id);
        if (!existing) return null;
        const intervalKm =
          value.input.intervalKm === undefined
            ? existing.interval_km
            : value.input.intervalKm;
        const intervalMonths =
          value.input.intervalMonths === undefined
            ? existing.interval_months
            : value.input.intervalMonths;
        if (
          (existing.interval_km != null || existing.interval_months != null) &&
          intervalKm == null &&
          intervalMonths == null
        ) {
          throw new BadRequestException();
        }
        const record = await store.update(
          "maintenanceTemplates",
          value.id,
          value.input,
        );
        return record ? maintenanceTemplateResult(record) : null;
      },
    );
  }

  deleteRule(principal: Principal, id: string, key?: string | null) {
    return new MutationBoundary(this.database.adapter).execute(
      principal,
      "deleteMaintenanceTemplate",
      key,
      { id },
      (db, value) =>
        forPrincipal(db, principal).delete("maintenanceTemplates", value.id),
    );
  }

  async history(
    principal: Principal,
    motorcycleId: string,
    pagination?: PaginationInput,
  ) {
    pagination = validatedPagination(pagination, 3);
    const rows = await forPrincipal(
      this.database.adapter,
      principal,
    ).maintenanceHistory(motorcycleId, pagination);
    return rows.map(maintenanceEventResult);
  }

  async complete(principal: Principal, input: CompleteMaintenanceInput) {
    requireDevelopmentMutation();
    const store = forPrincipal(this.database.adapter, principal);
    const motorcycle = await store.get("motorcycles", input.motorcycleId);
    if (!motorcycle || motorcycle.archived_at !== null) return null;
    if (
      input.templateId &&
      !(await store.get("maintenanceTemplates", input.templateId))
    ) {
      return null;
    }
    const record = await store.addMaintenanceEvent(input);
    return record ? maintenanceEventResult(record) : null;
  }

  async schedule(
    principal: Principal,
    motorcycleId: string,
    pagination?: PaginationInput,
  ) {
    pagination = validatedPagination(pagination, 2);
    const store = forPrincipal(this.database.adapter, principal);
    const motorcycle = await store.get("motorcycles", motorcycleId);
    if (!motorcycle || motorcycle.archived_at !== null) return [];
    const asOf = new Date();
    const [rules, history, currentKilometers] = await Promise.all([
      store.list("maintenanceTemplates", pagination),
      this.allPages(
        (cursor) =>
          store.maintenanceHistory(motorcycleId, {
            cursor,
            limit: MAX_PAGE_SIZE,
          }),
        (row) => recordCursor(row, "performed_at", true),
      ),
      store.currentOdometer(motorcycleId, asOf),
    ]);
    return rules.map((record) => {
      const due = calculateMaintenanceDue(
        maintenanceTemplateResult(record),
        history.map((event) => ({
          templateId: event.template_id as string | null,
          performedAt: event.performed_at as Date | string,
          kilometers: event.kilometers as number | null,
          createdAt: event.created_at as Date | string,
        })),
        currentKilometers,
        asOf,
      );
      return {
        ...due,
        nextDueKilometers: due.nextDueKilometers?.toString() ?? null,
        cursor: recordCursor(record, "created_at"),
      };
    });
  }

  private async allPages<T extends Record<string, unknown>>(
    load: (cursor?: string) => Promise<T[]>,
    cursorFor: (record: T) => string,
  ) {
    const records: T[] = [];
    let cursor: string | undefined;
    while (true) {
      const page = await load(cursor);
      records.push(...page);
      if (page.length < MAX_PAGE_SIZE) return records;
      cursor = cursorFor(page[page.length - 1]);
    }
  }
}

function requireDevelopmentMutation() {
  if (!isLocalMock(process.env)) {
    throw new ServiceUnavailableException();
  }
}

function maintenanceTemplateResult(record: Record<string, unknown>): {
  id: string;
  name: string;
  intervalKm: number | null;
  intervalMonths: number | null;
  cursor: string;
} {
  return {
    id: record.id as string,
    name: record.name as string,
    intervalKm: record.interval_km as number | null,
    intervalMonths: record.interval_months as number | null,
    cursor: recordCursor(record, "created_at"),
  };
}

function maintenanceEventResult(record: Record<string, unknown>) {
  return {
    id: record.id,
    motorcycleId: record.motorcycle_id,
    templateId: record.template_id,
    description: record.description,
    performedAt: timestampResult(record.performed_at),
    kilometers: record.kilometers,
    cursor: recordCursor(record, "performed_at", true),
  };
}

function timestampResult(value: unknown) {
  const parsed = value instanceof Date ? value : new Date(String(value));
  return parsed.toISOString();
}

function timestampCursorValue(value: unknown) {
  if (!(value instanceof Date) && typeof value !== "string") {
    throw new Error("Invalid database timestamp");
  }
  return normalizeTimestamp(value);
}

function recordCursor(
  record: Record<string, unknown>,
  timestampField: string,
  history = false,
) {
  const createdAt = timestampCursorValue(record.created_at);
  return history
    ? encodePaginationCursor([
        timestampCursorValue(record[timestampField]),
        createdAt,
        record.id as string,
      ])
    : encodePaginationCursor([createdAt, record.id as string]);
}

function motorcycleResult(record: Record<string, unknown>) {
  const archivedAt = record.archived_at;
  return {
    id: record.id,
    name: record.name,
    vin: record.vin,
    archivedAt:
      archivedAt instanceof Date ? archivedAt.toISOString() : archivedAt,
    cursor: recordCursor(record, "created_at"),
  };
}

function odometerResult(record: Record<string, unknown>) {
  return {
    id: record.id,
    motorcycleId: record.motorcycle_id,
    kilometers: record.kilometers,
    recordedAt: timestampResult(record.recorded_at),
    correctionOfId: record.correction_of_id,
    correctionReason: record.correction_reason,
    cursor: recordCursor(record, "recorded_at", true),
  };
}

@ObjectType()
class Motorcycle {
  @Field(() => ID)
  id!: string;

  @Field()
  name!: string;

  @Field(() => String, { nullable: true })
  vin!: string | null;

  @Field(() => String, { nullable: true })
  archivedAt!: string | null;

  @Field()
  cursor!: string;
}

@InputType()
class CreateMotorcycleInput {
  @Field()
  @IsString()
  @Length(1, 255)
  @Matches(/\S/)
  name!: string;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @Matches(/\S/)
  vin?: string | null;
}

@InputType()
export class UpdateMotorcycleInput {
  @Field(() => String, { nullable: true })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Length(1, 255)
  @Matches(/\S/)
  name?: string;

  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @Matches(/\S/)
  vin?: string | null;
}

@ObjectType()
class OdometerReading {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  motorcycleId!: string;

  @Field(() => Int)
  kilometers!: number;

  @Field(() => String)
  recordedAt!: string;

  @Field(() => ID, { nullable: true })
  correctionOfId!: string | null;

  @Field(() => String, { nullable: true })
  correctionReason!: string | null;

  @Field()
  cursor!: string;
}

@InputType()
export class CreateOdometerReadingInput {
  @Field(() => ID)
  @IsUUID()
  motorcycleId!: string;

  @Field(() => Int)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  kilometers!: number;

  @Field(() => String)
  @IsDateString()
  recordedAt!: string;
}

@InputType()
export class CorrectOdometerReadingInput {
  @Field(() => ID)
  @IsUUID()
  readingId!: string;

  @Field(() => Int)
  @IsInt()
  @Min(0)
  @Max(2147483647)
  kilometers!: number;

  @Field(() => String)
  @IsDateString()
  recordedAt!: string;

  @Field()
  @IsString()
  @Length(1, 1000)
  @Matches(/\S/)
  reason!: string;
}

@ObjectType()
class MaintenanceTemplate {
  @Field(() => ID)
  id!: string;

  @Field()
  name!: string;

  @Field(() => Int, { nullable: true })
  intervalKm!: number | null;

  @Field(() => Int, { nullable: true })
  intervalMonths!: number | null;

  @Field()
  cursor!: string;
}

@ObjectType()
class MaintenanceEvent {
  @Field(() => ID)
  id!: string;

  @Field(() => ID)
  motorcycleId!: string;

  @Field(() => ID, { nullable: true })
  templateId!: string | null;

  @Field()
  description!: string;

  @Field()
  performedAt!: string;

  @Field(() => Int, { nullable: true })
  kilometers!: number | null;

  @Field()
  cursor!: string;
}

@ObjectType()
class MaintenanceDue {
  @Field(() => ID)
  templateId!: string;

  @Field()
  name!: string;

  @Field(() => Int, { nullable: true })
  intervalKm!: number | null;

  @Field(() => Int, { nullable: true })
  intervalMonths!: number | null;

  @Field(() => String, { nullable: true })
  lastPerformedAt!: string | null;

  @Field(() => Int, { nullable: true })
  lastPerformedKilometers!: number | null;

  @Field(() => String, { nullable: true })
  nextDueAt!: string | null;

  @Field(() => String, { nullable: true })
  nextDueKilometers!: string | null;

  @Field()
  status!: string;

  @Field(() => [String])
  dueBy!: string[];

  @Field()
  cursor!: string;
}

@InputType()
class MaintenanceRuleInput {
  @Field()
  @IsString()
  @Length(1, 255)
  @Matches(/\S/)
  name!: string;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2147483647)
  intervalKm?: number | null;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_INTERVAL_MONTHS)
  intervalMonths?: number | null;
}

@InputType()
class UpdateMaintenanceRuleInput {
  @Field(() => String, { nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 255)
  @Matches(/\S/)
  name?: string;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2147483647)
  intervalKm?: number | null;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_INTERVAL_MONTHS)
  intervalMonths?: number | null;
}

@InputType()
class CompleteMaintenanceInput {
  @Field(() => ID)
  @IsUUID()
  motorcycleId!: string;

  @Field(() => ID, { nullable: true })
  @IsOptional()
  @IsUUID()
  templateId?: string | null;

  @Field()
  @IsString()
  @Length(1, 5000)
  @Matches(/\S/)
  description!: string;

  @Field()
  @IsDateString()
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/)
  performedAt!: string;

  @Field(() => Int, { nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2147483647)
  kilometers?: number | null;
}

@ObjectType()
class MutationStatus {
  @Field()
  state!: string;

  @Field(() => String, { nullable: true })
  result!: string | null;
}

@Resolver(() => Motorcycle)
class MotorcyclesResolver {
  constructor(
    private readonly motorcycles: MotorcyclesService,
    private readonly database: Database,
  ) {}

  @Query(() => MutationStatus)
  mutationStatus(
    @Args("operation", { type: () => String }) operation: string,
    @Args("key", { type: () => String }) key: string,
    @Context() context: ApiContext,
  ) {
    return new MutationBoundary(this.database.adapter).status(
      context.principal!,
      operation,
      key,
    );
  }

  @Query(() => [Motorcycle])
  motorcyclesList(
    @Args("includeArchived", { type: () => Boolean, nullable: true })
    includeArchived: boolean | undefined,
    @Args("limit", { type: () => Int, nullable: true })
    limit: number | undefined,
    @Args("cursor", { type: () => String, nullable: true })
    cursor: string | undefined,
    @Context() context: ApiContext,
  ) {
    return this.motorcycles.list(context.principal!, includeArchived ?? false, {
      limit,
      cursor,
    });
  }

  @Query(() => Motorcycle, { nullable: true })
  motorcycle(
    @Args("id", { type: () => ID }, new ParseUUIDPipe())
    id: string,
    @Context() context: ApiContext,
  ) {
    context.motorcycleLoader ??= new DataLoader((ids: readonly string[]) =>
      Promise.all(
        ids.map((key) => this.motorcycles.get(context.principal!, key)),
      ),
    );
    return context.motorcycleLoader.load(id);
  }

  @Mutation(() => Motorcycle)
  createMotorcycle(
    @Args("input") input: CreateMotorcycleInput,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | null,
    @Context() context: ApiContext,
  ) {
    return this.motorcycles.create(
      context.principal!,
      input.name,
      input.vin,
      key,
    );
  }

  @Mutation(() => Motorcycle, { nullable: true })
  updateMotorcycle(
    @Args("id", { type: () => ID }, new ParseUUIDPipe()) id: string,
    @Args("input") input: UpdateMotorcycleInput,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | null,
    @Context() context: ApiContext,
  ) {
    if (Object.values(input).every((value) => value === undefined)) {
      throw new GraphQLError("Invalid request", {
        extensions: { code: "BAD_USER_INPUT" },
      });
    }
    return this.motorcycles.update(context.principal!, id, input, key);
  }

  @Mutation(() => Motorcycle, { nullable: true })
  archiveMotorcycle(
    @Args("id", { type: () => ID }, new ParseUUIDPipe()) id: string,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | null,
    @Context() context: ApiContext,
  ) {
    return this.motorcycles.archive(context.principal!, id, key);
  }

  @Mutation(() => Motorcycle, { nullable: true })
  restoreMotorcycle(
    @Args("id", { type: () => ID }, new ParseUUIDPipe()) id: string,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | null,
    @Context() context: ApiContext,
  ) {
    return this.motorcycles.restore(context.principal!, id, key);
  }

  @Mutation(() => Boolean)
  deleteMotorcycle(
    @Args("id", { type: () => ID }, new ParseUUIDPipe()) id: string,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | null,
    @Context() context: ApiContext,
  ) {
    return this.motorcycles.delete(context.principal!, id, key);
  }
}

@Resolver(() => OdometerReading)
class OdometerResolver {
  constructor(private readonly odometer: OdometerService) {}

  @Query(() => [OdometerReading])
  odometerReadings(
    @Args("motorcycleId", { type: () => ID }, new ParseUUIDPipe())
    motorcycleId: string,
    @Args("limit", { type: () => Int, nullable: true })
    limit: number | undefined,
    @Args("cursor", { type: () => String, nullable: true })
    cursor: string | undefined,
    @Context() context: ApiContext,
  ) {
    return this.odometer.history(context.principal!, motorcycleId, {
      limit,
      cursor,
    });
  }

  @Mutation(() => OdometerReading, { nullable: true })
  addOdometerReading(
    @Args("input") input: CreateOdometerReadingInput,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | null,
    @Context() context: ApiContext,
  ) {
    return this.odometer.add(context.principal!, input, key);
  }

  @Mutation(() => OdometerReading, { nullable: true })
  correctOdometerReading(
    @Args("input") input: CorrectOdometerReadingInput,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | null,
    @Context() context: ApiContext,
  ) {
    return this.odometer.correct(context.principal!, input, key);
  }
}

@Resolver(() => MaintenanceTemplate)
class MaintenanceResolver {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Query(() => [MaintenanceTemplate])
  maintenanceTemplates(
    @Args("limit", { type: () => Int, nullable: true })
    limit: number | undefined,
    @Args("cursor", { type: () => String, nullable: true })
    cursor: string | undefined,
    @Context() context: ApiContext,
  ) {
    return this.maintenance.listRules(context.principal!, { limit, cursor });
  }

  @Query(() => [MaintenanceEvent])
  maintenanceHistory(
    @Args("motorcycleId", { type: () => ID }, new ParseUUIDPipe())
    motorcycleId: string,
    @Args("limit", { type: () => Int, nullable: true })
    limit: number | undefined,
    @Args("cursor", { type: () => String, nullable: true })
    cursor: string | undefined,
    @Context() context: ApiContext,
  ) {
    return this.maintenance.history(context.principal!, motorcycleId, {
      limit,
      cursor,
    });
  }

  @Query(() => [MaintenanceDue])
  maintenanceSchedule(
    @Args("motorcycleId", { type: () => ID }, new ParseUUIDPipe())
    motorcycleId: string,
    @Args("limit", { type: () => Int, nullable: true })
    limit: number | undefined,
    @Args("cursor", { type: () => String, nullable: true })
    cursor: string | undefined,
    @Context() context: ApiContext,
  ) {
    return this.maintenance.schedule(context.principal!, motorcycleId, {
      limit,
      cursor,
    });
  }

  @Mutation(() => MaintenanceTemplate)
  createMaintenanceTemplate(
    @Args("input") input: MaintenanceRuleInput,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | undefined,
    @Context() context: ApiContext,
  ) {
    return this.maintenance.createRule(context.principal!, input, key);
  }

  @Mutation(() => MaintenanceTemplate, { nullable: true })
  updateMaintenanceTemplate(
    @Args("id", { type: () => ID }, new ParseUUIDPipe()) id: string,
    @Args("input") input: UpdateMaintenanceRuleInput,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | undefined,
    @Context() context: ApiContext,
  ) {
    return this.maintenance.updateRule(context.principal!, id, input, key);
  }

  @Mutation(() => Boolean)
  deleteMaintenanceTemplate(
    @Args("id", { type: () => ID }, new ParseUUIDPipe()) id: string,
    @Args("idempotencyKey", { type: () => String, nullable: true })
    key: string | undefined,
    @Context() context: ApiContext,
  ) {
    return this.maintenance.deleteRule(context.principal!, id, key);
  }

  @Mutation(() => MaintenanceEvent, { nullable: true })
  completeMaintenance(
    @Args("input") input: CompleteMaintenanceInput,
    @Context() context: ApiContext,
  ) {
    return this.maintenance.complete(context.principal!, input);
  }
}

@Controller()
class HealthController {
  constructor(private readonly database: Database) {}

  @Get("health")
  @Public()
  health() {
    return { status: "ok" };
  }

  @Get("ready")
  @Public()
  async ready() {
    if (isProductionHttpRuntime()) return { status: "ok" };
    try {
      if (!this.database.pool) throw new ServiceUnavailableException();
      await this.database.pool.query("select 1");
      return { status: "ok" };
    } catch {
      throw new ServiceUnavailableException();
    }
  }
}

export function formatError(
  error: GraphQLFormattedError,
  rawError?: unknown,
): GraphQLFormattedError {
  const code = error.extensions?.code;
  const resolverError =
    rawError === undefined ? undefined : unwrapResolverError(rawError);
  if (resolverError instanceof DatabaseUnavailableError) {
    return {
      message: "Service temporarily unavailable",
      extensions: { code: "SERVICE_UNAVAILABLE", retryable: true },
    };
  }
  if (code === "SERVICE_UNAVAILABLE") {
    return {
      message: "Service temporarily unavailable",
      extensions: { code: "SERVICE_UNAVAILABLE", retryable: true },
    };
  }
  if (
    code === "IDEMPOTENCY_KEY_REQUIRED" ||
    code === "IDEMPOTENCY_CONFLICT" ||
    code === "MUTATION_OUTCOME_UNKNOWN" ||
    code === "RECONCILIATION_UNAVAILABLE"
  ) {
    const messages: Record<string, string> = {
      IDEMPOTENCY_KEY_REQUIRED: "Idempotency key required",
      IDEMPOTENCY_CONFLICT: "Idempotency key conflicts with a previous request",
      MUTATION_OUTCOME_UNKNOWN:
        "Mutation outcome unknown; reconcile using the same key",
      RECONCILIATION_UNAVAILABLE: "Reconciliation temporarily unavailable",
    };
    return { message: messages[code], extensions: { code } };
  }
  if (
    code === "GRAPHQL_PARSE_FAILED" ||
    code === "GRAPHQL_VALIDATION_FAILED" ||
    code === "BAD_USER_INPUT"
  ) {
    return {
      message: "Invalid request",
      extensions: { code: "BAD_USER_INPUT" },
    };
  }
  if (
    code === "UNAUTHENTICATED" ||
    (error.extensions?.originalError &&
      typeof error.extensions.originalError === "object" &&
      "statusCode" in error.extensions.originalError &&
      error.extensions.originalError.statusCode === 401)
  ) {
    return {
      message: "Authentication required",
      extensions: { code: "UNAUTHENTICATED" },
    };
  }
  if (
    error.extensions?.originalError &&
    typeof error.extensions.originalError === "object" &&
    "statusCode" in error.extensions.originalError &&
    error.extensions.originalError.statusCode === 400
  ) {
    return {
      message: "Invalid request",
      extensions: { code: "BAD_USER_INPUT" },
    };
  }
  return {
    message: "Internal server error",
    extensions: { code: "INTERNAL_SERVER_ERROR" },
  };
}

export const GRAPHQL_MUTATION_POLICY = {
  createMotorcycle: "reconciled",
  updateMotorcycle: "reconciled",
  archiveMotorcycle: "reconciled",
  restoreMotorcycle: "reconciled",
  deleteMotorcycle: "reconciled",
  addOdometerReading: "reconciled",
  correctOdometerReading: "reconciled",
  createMaintenanceTemplate: "reconciled",
  updateMaintenanceTemplate: "reconciled",
  deleteMaintenanceTemplate: "reconciled",
  completeMaintenance: "locally-blocked",
} as const;

const blockUnreconciledMutation: ValidationRule = (
  context: ValidationContext,
) => ({
  Field(node) {
    if (
      isProductionHttpRuntime() &&
      context.getParentType() === context.getSchema().getMutationType() &&
      GRAPHQL_MUTATION_POLICY[
        node.name.value as keyof typeof GRAPHQL_MUTATION_POLICY
      ] === "locally-blocked"
    ) {
      context.reportError(
        new GraphQLError("Mutation is unavailable in this runtime", {
          nodes: node,
        }),
      );
    }
  },
});

export function validateGraphQLMutationPolicy(schema: GraphQLSchema) {
  const mutationType = schema.getMutationType();
  const schemaMutations = mutationType
    ? Object.keys(mutationType.getFields())
    : [];
  const registeredMutations = Object.keys(GRAPHQL_MUTATION_POLICY);
  if (
    schemaMutations.length !== registeredMutations.length ||
    schemaMutations.some(
      (field) => !Object.hasOwn(GRAPHQL_MUTATION_POLICY, field),
    ) ||
    registeredMutations.some((field) => !schemaMutations.includes(field))
  ) {
    throw new Error("GraphQL mutation policy does not match the schema");
  }
  return true;
}

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      sortSchema: true,
      validationRules: [blockUnreconciledMutation],
      context: ({ req }: { req: AuthenticatedRequest }): ApiContext => ({
        req,
        principal: req.authenticatedPrincipal,
      }),
      formatError,
    }),
  ],
  controllers: [HealthController],
  providers: [
    Database,
    AuthService,
    MotorcyclesService,
    OdometerService,
    MaintenanceService,
    MotorcyclesResolver,
    OdometerResolver,
    MaintenanceResolver,
    { provide: APP_GUARD, useClass: AuthGuard },
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(GraphQLHttpBoundaryMiddleware)
      .forRoutes({ path: "graphql", method: RequestMethod.ALL });
  }
}
