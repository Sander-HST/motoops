ALTER TABLE "motorcycles" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD COLUMN "correction_of_id" uuid;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD COLUMN "correction_reason" text;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_readings_owner_id_motorcycle_id_id_unique" UNIQUE("owner_id","motorcycle_id","id");--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_readings_owner_id_motorcycle_id_correction_of_id_odometer_readings_owner_id_motorcycle_id_id_fk" FOREIGN KEY ("owner_id","motorcycle_id","correction_of_id") REFERENCES "public"."odometer_readings"("owner_id","motorcycle_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_correction_reason_consistency" CHECK (("odometer_readings"."correction_of_id" is null and "odometer_readings"."correction_reason" is null) or ("odometer_readings"."correction_of_id" is not null and length(trim("odometer_readings"."correction_reason")) > 0));--> statement-breakpoint
CREATE FUNCTION reject_odometer_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'UPDATE' OR pg_trigger_depth() = 1 THEN
		RAISE EXCEPTION 'odometer readings are immutable';
	END IF;
	RETURN OLD;
END;
$$;--> statement-breakpoint
CREATE TRIGGER odometer_readings_immutable
BEFORE UPDATE OR DELETE ON odometer_readings
FOR EACH ROW EXECUTE FUNCTION reject_odometer_mutation();