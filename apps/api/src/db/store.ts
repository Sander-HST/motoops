import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";

const id = z.uuid();
const name = z.string().trim().min(1).max(255);
const description = z.string().trim().min(1).max(5000);
const kilometers = z.number().int().min(0).max(2147483647);
const positiveInt = z.number().int().min(1).max(2147483647);
const instant = z.iso.datetime({ offset: true });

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
      intervalMonths: positiveInt.nullable().optional(),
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

// Only call this with a principal verified by the external authentication boundary.
export function forPrincipal(db: NodePgDatabase, principal: Principal) {
  const ownerId = z.object({ userId: id }).strict().parse(principal).userId;

  function definition(entity: Entity) {
    if (!Object.hasOwn(entities, entity)) throw new Error("Unknown entity");
    return entities[entity];
  }

  function values(entity: Entity, input: unknown, update: boolean) {
    const def = definition(entity);
    const schema = z.strictObject(def.fields);
    const parsed = (update ? schema.partial() : schema).parse(input);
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
    async list(entity: Entity) {
      const def = definition(entity);
      const result = await db.execute(sql`
        select * from ${sql.identifier(def.table)}
        where owner_id = ${ownerId}
        order by created_at, id
      `);
      return result.rows;
    },
    async get(entity: Entity, recordId: string) {
      const def = definition(entity);
      const parsedId = id.parse(recordId);
      const result = await db.execute(sql`
        select * from ${sql.identifier(def.table)}
        where owner_id = ${ownerId} and id = ${parsedId}
      `);
      return result.rows[0] ?? null;
    },
    async update(entity: Entity, recordId: string, input: unknown) {
      const def = definition(entity);
      const parsedId = id.parse(recordId);
      const entries = values(entity, input, true);
      const result = await db.execute(sql`
        update ${sql.identifier(def.table)}
        set ${sql.join(
          entries.map((e) => sql`${e.column} = ${e.value}`),
          sql`, `,
        )},
            updated_at = now()
        where owner_id = ${ownerId} and id = ${parsedId}
        returning *
      `);
      return result.rows[0] ?? null;
    },
    async delete(entity: Entity, recordId: string) {
      const def = definition(entity);
      const parsedId = id.parse(recordId);
      const result = await db.execute(sql`
        delete from ${sql.identifier(def.table)}
        where owner_id = ${ownerId} and id = ${parsedId}
        returning id
      `);
      return result.rows.length !== 0;
    },
  };
}
