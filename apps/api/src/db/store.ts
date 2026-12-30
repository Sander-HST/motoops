import { sql } from "drizzle-orm";
import { z } from "zod";
import type { DatabaseAdapter } from "./adapter.js";

const id = z.uuid();
const name = z.string().trim().min(1).max(255);
const description = z.string().trim().min(1).max(5000);
const kilometers = z.number().int().min(0).max(2147483647);
const positiveInt = z.number().int().min(1).max(2147483647);
const maxIntervalMonths = 12000;
const instant = z.iso.datetime({ offset: true });
export const MAX_PAGE_SIZE = 100;
const pageSizeSchema = z.number().int().min(1).max(MAX_PAGE_SIZE);
const cursorSchema = z.string().min(1).max(512);
const timestampSchema = z.iso.datetime({ offset: true });
const decodedCursorSchema = z.union([
  z.tuple([timestampSchema, id]),
  z.tuple([timestampSchema, timestampSchema, id]),
]);

type Pagination = {
  limit?: number | null;
  cursor?: string | null;
};

function parsePagination({ limit, cursor }: Pagination = {}) {
  const pageSize = limit == null ? MAX_PAGE_SIZE : pageSizeSchema.parse(limit);
  const position =
    cursor == null
      ? null
      : (() => {
          const parsed = cursorSchema.parse(cursor);
          let decoded: unknown;
          try {
            decoded = JSON.parse(
              Buffer.from(parsed, "base64url").toString("utf8"),
            );
          } catch {
            throw new Error("Invalid pagination cursor");
          }
          return decodedCursorSchema.parse(decoded);
        })();
  return { limit: pageSize, position };
}

export function encodePaginationCursor(
  position: [string, string] | [string, string, string],
) {
  const parsed = decodedCursorSchema.parse(position);
  return Buffer.from(JSON.stringify(parsed)).toString("base64url");
}

function cursorAfter(createdAt: string, recordId: string) {
  return sql`and (created_at, id) > (${createdAt}::timestamptz, ${recordId}::uuid)`;
}

function cursorAfterHistory(
  timestampColumn: "recorded_at" | "performed_at",
  timestamp: string,
  createdAt: string,
  recordId: string,
) {
  return sql`and (${sql.identifier(timestampColumn)}, created_at, id) >
    (${timestamp}::timestamptz, ${createdAt}::timestamptz, ${recordId}::uuid)`;
}

function validateCursorShape(
  position: [string, string] | [string, string, string] | null,
  length: 2 | 3,
) {
  if (position && position.length !== length) {
    throw new Error("Invalid pagination cursor");
  }
}

export function validatePagination(
  pagination: Pagination | undefined,
  cursorLength: 2 | 3,
) {
  const { position } = parsePagination(pagination);
  validateCursorShape(position, cursorLength);
}

const entities = {
  motorcycles: {
    table: "motorcycles",
    fields: {
      name,
      vin: z.string().trim().min(1).max(255).nullable().optional(),
    },
    columns: { name: "name", vin: "vin" },
  },
  odometerReadings: {
    table: "odometer_readings",
    fields: { motorcycleId: id, kilometers, recordedAt: instant },
    columns: {
      motorcycleId: "motorcycle_id",
      kilometers: "kilometers",
      recordedAt: "recorded_at",
    },
  },
  maintenanceTemplates: {
    table: "maintenance_templates",
    fields: {
      name,
      intervalKm: positiveInt.nullable().optional(),
      intervalMonths: positiveInt.max(maxIntervalMonths).nullable().optional(),
    },
    columns: {
      name: "name",
      intervalKm: "interval_km",
      intervalMonths: "interval_months",
    },
  },
  maintenanceEvents: {
    table: "maintenance_events",
    fields: {
      motorcycleId: id,
      templateId: id.nullable().optional(),
      description,
      performedAt: instant,
      kilometers: kilometers.nullable().optional(),
    },
    columns: {
      motorcycleId: "motorcycle_id",
      templateId: "template_id",
      description: "description",
      performedAt: "performed_at",
      kilometers: "kilometers",
    },
  },
  repairs: {
    table: "repairs",
    fields: {
      motorcycleId: id,
      description,
      status: z.enum(["open", "completed"]).optional(),
    },
    columns: {
      motorcycleId: "motorcycle_id",
      description: "description",
      status: "status",
    },
  },
  suppliers: {
    table: "suppliers",
    fields: { name },
    columns: { name: "name" },
  },
  parts: {
    table: "parts",
    fields: {
      name,
      quantity: positiveInt.optional(),
      supplierId: id.nullable().optional(),
      repairId: id.nullable().optional(),
    },
    columns: {
      name: "name",
      quantity: "quantity",
      supplierId: "supplier_id",
      repairId: "repair_id",
    },
  },
} as const;

export type Entity = keyof typeof entities;
export type Principal = { userId: string };

function executeRead(
  db: DatabaseAdapter,
  query: Parameters<DatabaseAdapter["execute"]>[0],
) {
  return db.executeRead ? db.executeRead(query) : db.execute(query);
}

// Only call this with a principal verified by the external authentication boundary.
export function forPrincipal(db: DatabaseAdapter, principal: Principal) {
  const ownerId = z.object({ userId: id }).strict().parse(principal).userId;

  function definition(entity: Entity) {
    if (!Object.hasOwn(entities, entity)) throw new Error("Unknown entity");
    return entities[entity];
  }

  function values(entity: Entity, input: unknown, update: boolean) {
    const def = definition(entity);
    const schema = z.strictObject(def.fields);
    const parsed = (update ? schema.partial() : schema).parse(input);
    if (
      entity === "maintenanceTemplates" &&
      !update &&
      parsed.intervalKm == null &&
      parsed.intervalMonths == null
    ) {
      throw new Error("Maintenance interval required");
    }
    const entries = Object.entries(parsed).filter(
      ([, value]) => value !== undefined,
    );
    if (update && entries.length === 0) throw new Error("Empty update");
    const columns: Record<string, string> = def.columns;
    return entries.map(([key, value]) => ({
      column: sql.identifier(columns[key]),
      value: sql`${value}`,
    }));
  }

  return {
    async create(entity: Entity, input: unknown) {
      if (entity === "odometerReadings") {
        throw new Error("Use an append-only odometer operation");
      }
      const def = definition(entity);
      const entries = values(entity, input, false);
      const result = await db.execute(sql`
        insert into ${sql.identifier(def.table)}
        (${sql.join([sql.identifier("owner_id"), ...entries.map((e) => e.column)], sql`, `)})
        values (${sql.join([sql`${ownerId}`, ...entries.map((e) => e.value)], sql`, `)})
        returning *
      `);
      return result.rows[0];
    },
    async list(entity: Entity, pagination?: Pagination) {
      const def = definition(entity);
      const { limit, position } = parsePagination(pagination);
      validateCursorShape(position, 2);
      const result = await executeRead(
        db,
        sql`
        select * from ${sql.identifier(def.table)}
        where owner_id = ${ownerId}
        ${entity === "motorcycles" ? sql`and archived_at is null` : sql``}
        ${position ? cursorAfter(position[0], position[1]) : sql``}
        order by created_at, id
        limit ${limit}
      `,
      );
      return result.rows;
    },
    async listMotorcycles(includeArchived = false, pagination?: Pagination) {
      const include = z.boolean().parse(includeArchived);
      const { limit, position } = parsePagination(pagination);
      validateCursorShape(position, 2);
      const result = await executeRead(
        db,
        sql`
        select * from motorcycles
        where owner_id = ${ownerId}
          and (${include} or archived_at is null)
          ${position ? cursorAfter(position[0], position[1]) : sql``}
        order by created_at, id
        limit ${limit}
      `,
      );
      return result.rows;
    },
    async get(entity: Entity, recordId: string) {
      const def = definition(entity);
      const parsedId = id.parse(recordId);
      const result = await executeRead(
        db,
        sql`
        select * from ${sql.identifier(def.table)}
        where owner_id = ${ownerId} and id = ${parsedId}
      `,
      );
      return result.rows[0] ?? null;
    },
    async update(entity: Entity, recordId: string, input: unknown) {
      if (entity === "odometerReadings") {
        throw new Error("Odometer readings are immutable");
      }
      const def = definition(entity);
      const parsedId = id.parse(recordId);
      const entries = values(entity, input, true);
      const maintenancePatch =
        entity === "maintenanceTemplates"
          ? z
              .strictObject(entities.maintenanceTemplates.fields)
              .partial()
              .parse(input)
          : null;
      const intervalKmAfter =
        maintenancePatch?.intervalKm === undefined
          ? sql`interval_km`
          : sql`${maintenancePatch.intervalKm}::integer`;
      const intervalMonthsAfter =
        maintenancePatch?.intervalMonths === undefined
          ? sql`interval_months`
          : sql`${maintenancePatch.intervalMonths}::integer`;
      const result = await db.execute(sql`
        update ${sql.identifier(def.table)}
        set ${sql.join(
          entries.map((e) => sql`${e.column} = ${e.value}`),
          sql`, `,
        )},
            updated_at = now()
        where owner_id = ${ownerId} and id = ${parsedId}
          ${entity === "motorcycles" ? sql`and archived_at is null` : sql``}
          ${
            entity === "maintenanceTemplates"
              ? sql`and (
                ${intervalKmAfter} is not null
                or ${intervalMonthsAfter} is not null
                or (interval_km is null and interval_months is null)
              )`
              : sql``
          }
        returning *
      `);
      return result.rows[0] ?? null;
    },
    async delete(entity: Entity, recordId: string) {
      if (entity === "odometerReadings") {
        throw new Error("Odometer readings are immutable");
      }
      const def = definition(entity);
      const parsedId = id.parse(recordId);
      const result = await db.execute(sql`
        delete from ${sql.identifier(def.table)}
        where owner_id = ${ownerId} and id = ${parsedId}
          ${
            entity === "motorcycles"
              ? sql`and not exists (
                select 1 from odometer_readings
                where owner_id = ${ownerId} and motorcycle_id = ${parsedId}
              )`
              : entity === "maintenanceTemplates"
                ? sql`and not exists (
                  select 1 from maintenance_events
                  where owner_id = ${ownerId} and template_id = ${parsedId}
                )`
                : sql``
          }
        returning id
      `);
      return result.rows.length !== 0;
    },
    async archiveMotorcycle(recordId: string, archived: boolean) {
      const parsedId = id.parse(recordId);
      const shouldArchive = z.boolean().parse(archived);
      const result = await db.execute(sql`
        update motorcycles
        set archived_at = ${shouldArchive ? sql`coalesce(archived_at, now())` : sql`null`},
            updated_at = now()
        where owner_id = ${ownerId} and id = ${parsedId}
        returning *
      `);
      return result.rows[0] ?? null;
    },
    async odometerHistory(motorcycleId: string, pagination?: Pagination) {
      const parsedId = id.parse(motorcycleId);
      const { limit, position } = parsePagination(pagination);
      validateCursorShape(position, 3);
      const historyPosition = position as [string, string, string] | null;
      const result = await executeRead(
        db,
        sql`
        select * from odometer_readings
        where owner_id = ${ownerId} and motorcycle_id = ${parsedId}
          ${
            historyPosition
              ? cursorAfterHistory(
                  "recorded_at",
                  historyPosition[0],
                  historyPosition[1],
                  historyPosition[2],
                )
              : sql``
          }
        order by recorded_at, created_at, id
        limit ${limit}
      `,
      );
      return result.rows;
    },
    async maintenanceHistory(motorcycleId: string, pagination?: Pagination) {
      const parsedId = id.parse(motorcycleId);
      const { limit, position } = parsePagination(pagination);
      validateCursorShape(position, 3);
      const historyPosition = position as [string, string, string] | null;
      const result = await executeRead(
        db,
        sql`
        select * from maintenance_events
        where owner_id = ${ownerId} and motorcycle_id = ${parsedId}
          ${
            historyPosition
              ? cursorAfterHistory(
                  "performed_at",
                  historyPosition[0],
                  historyPosition[1],
                  historyPosition[2],
                )
              : sql``
          }
        order by performed_at, created_at, id
        limit ${limit}
      `,
      );
      return result.rows;
    },
    async addMaintenanceEvent(input: unknown) {
      const parsed = z
        .strictObject({
          motorcycleId: id,
          templateId: id.nullable().optional(),
          description,
          performedAt: instant,
          kilometers: kilometers.nullable().optional(),
        })
        .parse(input);
      const result = await db.execute(sql`
        with active_motorcycle as (
          select id from motorcycles
          where owner_id = ${ownerId}
            and id = ${parsed.motorcycleId}
            and archived_at is null
          for share
        )
        insert into maintenance_events
          (owner_id, motorcycle_id, template_id, description, performed_at, kilometers)
        select ${ownerId}, active_motorcycle.id, ${parsed.templateId ?? null},
          ${parsed.description}, ${new Date(parsed.performedAt)},
          ${parsed.kilometers ?? null}
        from active_motorcycle
        returning *
      `);
      return result.rows[0] ?? null;
    },
    async currentOdometer(motorcycleId: string, asOf: Date) {
      const parsedId = id.parse(motorcycleId);
      const parsedAsOf = z.date().parse(asOf);
      const result = await executeRead(
        db,
        sql`
        select reading.kilometers from odometer_readings reading
        where reading.owner_id = ${ownerId}
          and reading.motorcycle_id = ${parsedId}
          and reading.recorded_at <= ${parsedAsOf}
          and not exists (
            select 1 from odometer_readings correction
            where correction.owner_id = ${ownerId}
              and correction.correction_of_id = reading.id
          )
        order by reading.recorded_at desc, reading.created_at desc, reading.id desc
        limit 1
      `,
      );
      return (result.rows[0]?.kilometers as number | null | undefined) ?? null;
    },
    async addOdometerReading(input: unknown) {
      const parsed = z
        .strictObject({
          motorcycleId: id,
          kilometers,
          recordedAt: instant,
        })
        .parse(input);
      const result = await db.execute(sql`
        insert into odometer_readings
          (owner_id, motorcycle_id, kilometers, recorded_at)
        select ${ownerId}, motorcycles.id, ${parsed.kilometers},
          ${new Date(parsed.recordedAt)}
        from motorcycles
        where motorcycles.owner_id = ${ownerId}
          and motorcycles.id = ${parsed.motorcycleId}
          and motorcycles.archived_at is null
        returning *
      `);
      return result.rows[0] ?? null;
    },
    async correctOdometerReading(input: unknown) {
      const parsed = z
        .strictObject({
          readingId: id,
          kilometers,
          recordedAt: instant,
          reason: z.string().trim().min(1).max(1000),
        })
        .parse(input);
      const target = await db.execute(sql`
        select motorcycle_id from odometer_readings
        where owner_id = ${ownerId} and id = ${parsed.readingId}
      `);
      const motorcycleId = target.rows[0]?.motorcycle_id;
      if (!motorcycleId) return null;
      const result = await db.execute(sql`
        insert into odometer_readings
          (owner_id, motorcycle_id, kilometers, recorded_at, correction_of_id, correction_reason)
        select ${ownerId}, motorcycles.id, ${parsed.kilometers},
          ${new Date(parsed.recordedAt)}, ${parsed.readingId}, ${parsed.reason}
        from motorcycles
        where motorcycles.owner_id = ${ownerId}
          and motorcycles.id = ${motorcycleId}
          and motorcycles.archived_at is null
        returning *
      `);
      return result.rows[0] ?? null;
    },
  };
}
