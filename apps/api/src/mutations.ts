import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { GraphQLError } from "graphql";
import { z } from "zod";
import type { DatabaseAdapter } from "./db/adapter.js";
import type { Principal } from "./db/store.js";
import { isLocalMock } from "./auth.js";

const id = z.uuid().transform((value) => value.toLowerCase());
const name = z.string().trim().min(1).max(255);
const vin = z.string().trim().min(1).max(255).nullable().optional();
const kilometers = z.number().int().min(0).max(2147483647);
const intervalKm = z.number().int().min(1).max(2147483647).nullable();
const intervalMonths = z.number().int().min(1).max(12000).nullable();
const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
const keySchema = z.string().regex(/^[A-Za-z0-9._~-]{1,128}$/);

const schemas = {
  createMotorcycle: z.strictObject({ name, vin: vin.default(null) }),
  updateMotorcycle: z.strictObject({
    id,
    input: z
      .strictObject({ name: name.optional(), vin })
      .refine((value) =>
        Object.values(value).some((entry) => entry !== undefined),
      ),
  }),
  archiveMotorcycle: z.strictObject({ id }),
  restoreMotorcycle: z.strictObject({ id }),
  deleteMotorcycle: z.strictObject({ id }),
  addOdometerReading: z.strictObject({
    motorcycleId: id,
    kilometers,
    recordedAt: instant,
  }),
  correctOdometerReading: z.strictObject({
    readingId: id,
    kilometers,
    recordedAt: instant,
    reason: z.string().trim().min(1).max(1000),
  }),
  createMaintenanceTemplate: z
    .strictObject({
      name,
      intervalKm: intervalKm.optional().default(null),
      intervalMonths: intervalMonths.optional().default(null),
    })
    .refine(
      (value) => value.intervalKm != null || value.intervalMonths != null,
    ),
  updateMaintenanceTemplate: z.strictObject({
    id,
    input: z
      .strictObject({
        name: name.optional(),
        intervalKm: intervalKm.optional(),
        intervalMonths: intervalMonths.optional(),
      })
      .refine((value) =>
        Object.values(value).some((entry) => entry !== undefined),
      ),
  }),
  deleteMaintenanceTemplate: z.strictObject({ id }),
};

export type MutationOperation = keyof typeof schemas;
const operationSchema = z.enum(
  Object.keys(schemas) as [MutationOperation, ...MutationOperation[]],
);

function error(code: string, message: string) {
  return new GraphQLError(message, { extensions: { code } });
}

function owner(principal: Principal) {
  return z.strictObject({ userId: id }).parse(principal).userId;
}

function parseKey(key: unknown) {
  const parsed = keySchema.safeParse(key);
  if (!parsed.success) throw error("BAD_USER_INPUT", "Invalid request");
  return parsed.data;
}

// The caller supplies only a principal verified by the authentication boundary.
export class MutationBoundary {
  constructor(private readonly db: DatabaseAdapter) {}

  async execute<T, I>(
    principal: Principal,
    operation: MutationOperation,
    key: string | null | undefined,
    input: I,
    perform: (db: DatabaseAdapter, input: I) => Promise<T>,
  ): Promise<T> {
    const ownerId = owner(principal);
    const parsed = schemas[operation].safeParse(input);
    if (!parsed.success) throw error("BAD_USER_INPUT", "Invalid request");
    const canonical = parsed.data as I;
    if (key == null && isLocalMock(process.env)) {
      return perform(this.db, canonical);
    }
    if (key == null)
      throw error("IDEMPOTENCY_KEY_REQUIRED", "Idempotency key required");
    const clientKey = parseKey(key);
    const fingerprint = `v1:${createHash("sha256")
      .update(JSON.stringify({ version: 1, operation, input: canonical }))
      .digest("hex")}`;
    let outcome: { conflict: true } | { conflict: false; result: T };
    try {
      outcome = await this.db.transaction(async (tx) => {
        const claimed = await tx.execute(sql`
          insert into mutation_operations (owner_id, operation, client_key, fingerprint, result)
          values (${ownerId}::uuid, ${operation}, ${clientKey}, ${fingerprint}, 'null'::jsonb)
          on conflict (owner_id, operation, client_key) do nothing
          returning fingerprint
        `);
        if (claimed.rows.length === 0) {
          const existing = await tx.execute(sql`
            select fingerprint, result::text as result_json from mutation_operations
            where owner_id = ${ownerId}::uuid and operation = ${operation} and client_key = ${clientKey}
          `);
          const row = existing.rows[0];
          if (!row) throw new Error("Missing operation");
          if (row.fingerprint !== fingerprint)
            return { conflict: true } as const;
          return {
            conflict: false,
            result: JSON.parse(row.result_json as string) as T,
          } as const;
        }
        const result = await perform(tx, canonical);
        const encoded = JSON.stringify(result);
        if (encoded === undefined || Buffer.byteLength(encoded) > 48 * 1024) {
          throw new Error("Invalid operation result");
        }
        await tx.execute(sql`
          update mutation_operations set result = ${encoded}::jsonb
          where owner_id = ${ownerId}::uuid and operation = ${operation} and client_key = ${clientKey}
        `);
        return { conflict: false, result } as const;
      });
    } catch {
      throw error(
        "MUTATION_OUTCOME_UNKNOWN",
        "Mutation outcome unknown; reconcile using the same key",
      );
    }
    if (outcome.conflict)
      throw error(
        "IDEMPOTENCY_CONFLICT",
        "Idempotency key conflicts with a previous request",
      );
    return outcome.result;
  }

  async status(principal: Principal, operation: string, key: string) {
    const ownerId = owner(principal);
    const parsedOperation = operationSchema.safeParse(operation);
    if (!parsedOperation.success)
      throw error("BAD_USER_INPUT", "Invalid request");
    const clientKey = parseKey(key);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const executeRead = this.db.executeRead ?? this.db.execute;
        const result = await executeRead.call(
          this.db,
          sql`
          select result::text as result_json from mutation_operations
          where owner_id = ${ownerId}::uuid and operation = ${parsedOperation.data} and client_key = ${clientKey}
        `,
        );
        return result.rows[0]
          ? { state: "COMMITTED", result: result.rows[0].result_json as string }
          : { state: "NOT_FOUND", result: null };
      } catch {
        // A status read is safe to retry; writes are never retried here.
      }
    }
    throw error(
      "RECONCILIATION_UNAVAILABLE",
      "Reconciliation temporarily unavailable",
    );
  }
}
