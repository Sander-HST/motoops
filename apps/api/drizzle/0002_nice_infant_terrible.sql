CREATE TABLE "mutation_operations" (
	"owner_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"client_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mutation_operations_owner_id_operation_client_key_unique" UNIQUE("owner_id","operation","client_key"),
	CONSTRAINT "mutation_operations_key_length" CHECK (length("mutation_operations"."client_key") between 1 and 128)
);
--> statement-breakpoint
ALTER TABLE "mutation_operations" ADD CONSTRAINT "mutation_operations_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;