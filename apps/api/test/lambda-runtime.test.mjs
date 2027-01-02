import assert from "node:assert/strict";
import { test } from "node:test";
import { GraphQLError, buildSchema } from "graphql";
import {
  GRAPHQL_MUTATION_POLICY,
  formatError,
  validateGraphQLMutationPolicy,
} from "../dist/app.js";
import { DatabaseUnavailableError } from "../dist/db/adapter.js";

function schema(fields) {
  return buildSchema(`
    type Query { ready: Boolean }
    type Mutation {
      ${fields.map((field) => `${field}: Boolean`).join("\n")}
    }
  `);
}

test("Lambda mutation registry rejects unlisted or stale schema mutations", () => {
  const registered = Object.keys(GRAPHQL_MUTATION_POLICY);
  assert.doesNotThrow(() => validateGraphQLMutationPolicy(schema(registered)));
  assert.equal(GRAPHQL_MUTATION_POLICY.createMotorcycle, "reconciled");
  for (const operation of [
    "createMaintenanceTemplate",
    "updateMaintenanceTemplate",
    "deleteMaintenanceTemplate",
  ]) {
    assert.equal(GRAPHQL_MUTATION_POLICY[operation], "reconciled");
  }
  assert.equal(GRAPHQL_MUTATION_POLICY.completeMaintenance, "locally-blocked");
  assert.throws(
    () => validateGraphQLMutationPolicy(schema([...registered, "newMutation"])),
    /mutation policy does not match the schema/,
  );
  assert.throws(
    () =>
      validateGraphQLMutationPolicy(
        schema(registered.filter((field) => field !== "createMotorcycle")),
      ),
    /mutation policy does not match the schema/,
  );
});

test("resuming read failures preserve a sanitized retryable GraphQL code", () => {
  const rawError = new GraphQLError("Resolver failed", {
    path: ["motorcyclesList"],
    originalError: new DatabaseUnavailableError(),
  });
  assert.deepEqual(
    formatError(
      { message: "Database temporarily unavailable", extensions: {} },
      rawError,
    ),
    {
      message: "Service temporarily unavailable",
      extensions: { code: "SERVICE_UNAVAILABLE", retryable: true },
    },
  );
});
