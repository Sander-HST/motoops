import "reflect-metadata";
import {
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Injectable,
  Module,
  OnApplicationShutdown,
  ParseUUIDPipe,
  SetMetadata,
  ServiceUnavailableException,
  UnauthorizedException,
  ValidationPipe,
} from "@nestjs/common";
import { APP_GUARD, APP_PIPE, Reflector } from "@nestjs/core";
import { ApolloDriver, type ApolloDriverConfig } from "@nestjs/apollo";
import {
  Args,
  Context,
  Field,
  GqlExecutionContext,
  GraphQLModule,
  ID,
  InputType,
  Mutation,
  ObjectType,
  Query,
  Resolver,
} from "@nestjs/graphql";
import { IsString, Length, Matches } from "class-validator";
import DataLoader from "dataloader";
import { drizzle } from "drizzle-orm/node-postgres";
import type { GraphQLFormattedError } from "graphql";
import type { Request } from "express";
import pg from "pg";
import { forPrincipal, type Principal } from "./db/store.js";

type MotorcycleRow = Record<string, unknown>;
type ApiContext = {
  req: Request;
  principal?: Principal;
  motorcycleLoader?: DataLoader<string, MotorcycleRow | null>;
};

const Public = () => SetMetadata("public", true);

export function validateAuthConfig(env: NodeJS.ProcessEnv) {
  if (env.AUTH_MODE && env.AUTH_MODE !== "mock") {
    throw new Error("Unsupported AUTH_MODE");
  }
  if (env.AUTH_MODE === "mock" && env.NODE_ENV !== "development") {
    throw new Error("Mock authentication requires NODE_ENV=development");
  }
}

@Injectable()
export class Database implements OnApplicationShutdown {
  readonly pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 2000,
  });
  readonly db = drizzle(this.pool);

  async onApplicationShutdown() {
    await this.pool.end();
  }
}

@Injectable()
export class AuthService {
  constructor(private readonly database: Database) {}

  async authenticate(req: Request): Promise<Principal> {
    if (
      process.env.NODE_ENV !== "development" ||
      process.env.AUTH_MODE !== "mock"
    ) {
      throw new UnauthorizedException();
    }
    const subject = req.headers["x-dev-user"];
    if (typeof subject !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(subject)) {
      throw new UnauthorizedException();
    }
    const result = await this.database.pool.query<{ id: string }>(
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
    context.principal ??= await this.auth.authenticate(context.req);
    return true;
  }
}

@Injectable()
export class MotorcyclesService {
  constructor(private readonly database: Database) {}

  list(principal: Principal) {
    return forPrincipal(this.database.db, principal).list("motorcycles");
  }

  get(principal: Principal, id: string) {
    return forPrincipal(this.database.db, principal).get("motorcycles", id);
  }

  create(principal: Principal, name: string) {
    return forPrincipal(this.database.db, principal).create("motorcycles", {
      name,
    });
  }
}

@ObjectType()
class Motorcycle {
  @Field(() => ID)
  id!: string;

  @Field()
  name!: string;
}

@InputType()
class CreateMotorcycleInput {
  @Field()
  @IsString()
  @Length(1, 255)
  @Matches(/\S/)
  name!: string;
}

@Resolver(() => Motorcycle)
class MotorcyclesResolver {
  constructor(private readonly motorcycles: MotorcyclesService) {}

  @Query(() => [Motorcycle])
  motorcyclesList(@Context() context: ApiContext) {
    return this.motorcycles.list(context.principal!);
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
    @Context() context: ApiContext,
  ) {
    return this.motorcycles.create(context.principal!, input.name);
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
    try {
      await this.database.pool.query("select 1");
      return { status: "ok" };
    } catch {
      throw new ServiceUnavailableException();
    }
  }
}

export function formatError(
  error: GraphQLFormattedError,
): GraphQLFormattedError {
  const code = error.extensions?.code;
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

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      sortSchema: true,
      context: ({ req }: { req: Request }): ApiContext => ({ req }),
      formatError,
    }),
  ],
  controllers: [HealthController],
  providers: [
    Database,
    AuthService,
    MotorcyclesService,
    MotorcyclesResolver,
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
export class AppModule {}
