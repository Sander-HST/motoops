CREATE TABLE "maintenance_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"motorcycle_id" uuid NOT NULL,
	"template_id" uuid,
	"description" text NOT NULL,
	"performed_at" timestamp with time zone NOT NULL,
	"kilometers" integer,
	CONSTRAINT "events_description_nonempty" CHECK (length(trim("maintenance_events"."description")) > 0),
	CONSTRAINT "events_kilometers_nonnegative" CHECK ("maintenance_events"."kilometers" >= 0)
);
--> statement-breakpoint
CREATE TABLE "maintenance_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"interval_km" integer,
	"interval_months" integer,
	CONSTRAINT "maintenance_templates_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "templates_name_nonempty" CHECK (length(trim("maintenance_templates"."name")) > 0),
	CONSTRAINT "templates_interval_km_positive" CHECK ("maintenance_templates"."interval_km" > 0),
	CONSTRAINT "templates_interval_months_positive" CHECK ("maintenance_templates"."interval_months" > 0)
);
--> statement-breakpoint
CREATE TABLE "motorcycles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"vin" text,
	CONSTRAINT "motorcycles_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "motorcycles_name_nonempty" CHECK (length(trim("motorcycles"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "odometer_readings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"motorcycle_id" uuid NOT NULL,
	"kilometers" integer NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "odometer_kilometers_nonnegative" CHECK ("odometer_readings"."kilometers" >= 0)
);
--> statement-breakpoint
CREATE TABLE "parts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"supplier_id" uuid,
	"repair_id" uuid,
	CONSTRAINT "parts_name_nonempty" CHECK (length(trim("parts"."name")) > 0),
	CONSTRAINT "parts_quantity_positive" CHECK ("parts"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "repairs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"motorcycle_id" uuid NOT NULL,
	"description" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	CONSTRAINT "repairs_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "repairs_description_nonempty" CHECK (length(trim("repairs"."description")) > 0),
	CONSTRAINT "repairs_status_valid" CHECK ("repairs"."status" in ('open', 'completed'))
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "suppliers_owner_id_id_unique" UNIQUE("owner_id","id"),
	CONSTRAINT "suppliers_name_nonempty" CHECK (length(trim("suppliers"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_subject_unique" UNIQUE("subject")
);
--> statement-breakpoint
ALTER TABLE "maintenance_events" ADD CONSTRAINT "maintenance_events_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_events" ADD CONSTRAINT "maintenance_events_owner_id_motorcycle_id_motorcycles_owner_id_id_fk" FOREIGN KEY ("owner_id","motorcycle_id") REFERENCES "public"."motorcycles"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_events" ADD CONSTRAINT "maintenance_events_owner_id_template_id_maintenance_templates_owner_id_id_fk" FOREIGN KEY ("owner_id","template_id") REFERENCES "public"."maintenance_templates"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maintenance_templates" ADD CONSTRAINT "maintenance_templates_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "motorcycles" ADD CONSTRAINT "motorcycles_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_readings_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_readings_owner_id_motorcycle_id_motorcycles_owner_id_id_fk" FOREIGN KEY ("owner_id","motorcycle_id") REFERENCES "public"."motorcycles"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parts" ADD CONSTRAINT "parts_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parts" ADD CONSTRAINT "parts_owner_id_supplier_id_suppliers_owner_id_id_fk" FOREIGN KEY ("owner_id","supplier_id") REFERENCES "public"."suppliers"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parts" ADD CONSTRAINT "parts_owner_id_repair_id_repairs_owner_id_id_fk" FOREIGN KEY ("owner_id","repair_id") REFERENCES "public"."repairs"("owner_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repairs" ADD CONSTRAINT "repairs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repairs" ADD CONSTRAINT "repairs_owner_id_motorcycle_id_motorcycles_owner_id_id_fk" FOREIGN KEY ("owner_id","motorcycle_id") REFERENCES "public"."motorcycles"("owner_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;