import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

const audit = () => ({
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  subject: text("subject").notNull().unique(),
  ...audit(),
});

export const cognitoIdentities = pgTable(
  "cognito_identities",
  {
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: uuid("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [unique().on(t.issuer, t.subject)],
);

export const mutationOperations = pgTable(
  "mutation_operations",
  {
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    operation: text("operation").notNull(),
    clientKey: text("client_key").notNull(),
    fingerprint: text("fingerprint").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique().on(t.ownerId, t.operation, t.clientKey),
    check(
      "mutation_operations_key_length",
      sql`length(${t.clientKey}) between 1 and 128`,
    ),
  ],
);

const owned = () => ({
  id: uuid("id").defaultRandom().primaryKey(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  ...audit(),
});

export const motorcycles = pgTable(
  "motorcycles",
  {
    ...owned(),
    name: text("name").notNull(),
    vin: text("vin"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    unique().on(t.ownerId, t.id),
    check("motorcycles_name_nonempty", sql`length(trim(${t.name})) > 0`),
  ],
);

export const odometerReadings = pgTable(
  "odometer_readings",
  {
    ...owned(),
    motorcycleId: uuid("motorcycle_id").notNull(),
    kilometers: integer("kilometers").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull(),
    correctionOfId: uuid("correction_of_id"),
    correctionReason: text("correction_reason"),
  },
  (t) => [
    foreignKey({
      columns: [t.ownerId, t.motorcycleId],
      foreignColumns: [motorcycles.ownerId, motorcycles.id],
    }).onDelete("cascade"),
    unique().on(t.ownerId, t.motorcycleId, t.id),
    foreignKey({
      columns: [t.ownerId, t.motorcycleId, t.correctionOfId],
      foreignColumns: [t.ownerId, t.motorcycleId, t.id],
    }),
    check("odometer_kilometers_nonnegative", sql`${t.kilometers} >= 0`),
    check(
      "odometer_correction_reason_consistency",
      sql`(${t.correctionOfId} is null and ${t.correctionReason} is null) or (${t.correctionOfId} is not null and length(trim(${t.correctionReason})) > 0)`,
    ),
  ],
);

export const maintenanceTemplates = pgTable(
  "maintenance_templates",
  {
    ...owned(),
    name: text("name").notNull(),
    intervalKm: integer("interval_km"),
    intervalMonths: integer("interval_months"),
  },
  (t) => [
    unique().on(t.ownerId, t.id),
    check("templates_name_nonempty", sql`length(trim(${t.name})) > 0`),
    check("templates_interval_km_positive", sql`${t.intervalKm} > 0`),
    check("templates_interval_months_positive", sql`${t.intervalMonths} > 0`),
  ],
);

export const maintenanceEvents = pgTable(
  "maintenance_events",
  {
    ...owned(),
    motorcycleId: uuid("motorcycle_id").notNull(),
    templateId: uuid("template_id"),
    description: text("description").notNull(),
    performedAt: timestamp("performed_at", { withTimezone: true }).notNull(),
    kilometers: integer("kilometers"),
  },
  (t) => [
    foreignKey({
      columns: [t.ownerId, t.motorcycleId],
      foreignColumns: [motorcycles.ownerId, motorcycles.id],
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.ownerId, t.templateId],
      foreignColumns: [maintenanceTemplates.ownerId, maintenanceTemplates.id],
    }),
    check(
      "events_description_nonempty",
      sql`length(trim(${t.description})) > 0`,
    ),
    check("events_kilometers_nonnegative", sql`${t.kilometers} >= 0`),
  ],
);

export const repairs = pgTable(
  "repairs",
  {
    ...owned(),
    motorcycleId: uuid("motorcycle_id").notNull(),
    description: text("description").notNull(),
    status: text("status").notNull().default("open"),
  },
  (t) => [
    unique().on(t.ownerId, t.id),
    foreignKey({
      columns: [t.ownerId, t.motorcycleId],
      foreignColumns: [motorcycles.ownerId, motorcycles.id],
    }).onDelete("cascade"),
    check(
      "repairs_description_nonempty",
      sql`length(trim(${t.description})) > 0`,
    ),
    check("repairs_status_valid", sql`${t.status} in ('open', 'completed')`),
  ],
);

export const suppliers = pgTable(
  "suppliers",
  {
    ...owned(),
    name: text("name").notNull(),
  },
  (t) => [
    unique().on(t.ownerId, t.id),
    check("suppliers_name_nonempty", sql`length(trim(${t.name})) > 0`),
  ],
);

export const parts = pgTable(
  "parts",
  {
    ...owned(),
    name: text("name").notNull(),
    quantity: integer("quantity").notNull().default(1),
    supplierId: uuid("supplier_id"),
    repairId: uuid("repair_id"),
  },
  (t) => [
    foreignKey({
      columns: [t.ownerId, t.supplierId],
      foreignColumns: [suppliers.ownerId, suppliers.id],
    }),
    foreignKey({
      columns: [t.ownerId, t.repairId],
      foreignColumns: [repairs.ownerId, repairs.id],
    }),
    check("parts_name_nonempty", sql`length(trim(${t.name})) > 0`),
    check("parts_quantity_positive", sql`${t.quantity} > 0`),
  ],
);
