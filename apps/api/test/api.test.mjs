import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { NestFactory } from "@nestjs/core";
import { GraphQLSchemaHost } from "@nestjs/graphql";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { printSchema } from "graphql";
import pg from "pg";
import {
  AppModule,
  MotorcyclesService,
  validateAuthConfig,
} from "../dist/app.js";

const { fetch } = globalThis;

async function server() {
  const app = await NestFactory.create(AppModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  return { app, url: await app.getUrl() };
}

async function graphql(url, query, user, variables) {
  const response = await fetch(`${url}/graphql`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(user ? { "x-dev-user": user } : {}),
    },
    body: JSON.stringify({ query, variables }),
  });
  return response.json();
}

test("mock authentication requires explicit development mode", () => {
  for (const NODE_ENV of [undefined, "test", "production"]) {
    assert.throws(() => validateAuthConfig({ NODE_ENV, AUTH_MODE: "mock" }));
  }
  assert.throws(() => validateAuthConfig({ AUTH_MODE: "unknown" }));
  assert.doesNotThrow(() =>
    validateAuthConfig({ NODE_ENV: "development", AUTH_MODE: "mock" }),
  );
});

test("public health and fail-closed GraphQL", async () => {
  process.env.NODE_ENV = "development";
  process.env.DATABASE_URL = "postgresql://127.0.0.1:1/unavailable";
  delete process.env.AUTH_MODE;
  const { app, url } = await server();
  try {
    const schema = printSchema(app.get(GraphQLSchemaHost).schema);
    assert.match(schema, /motorcycle\(id: ID!\): Motorcycle/);
    assert.match(
      schema,
      /createMotorcycle\(idempotencyKey: String, input: CreateMotorcycleInput!\)/,
    );
    assert.match(
      schema,
      /updateMotorcycle\(id: ID!, idempotencyKey: String, input:/,
    );
    assert.match(
      schema,
      /deleteMotorcycle\(id: ID!, idempotencyKey: String\): Boolean!/,
    );
    assert.match(
      schema,
      /mutationStatus\(key: String!, operation: String!\): MutationStatus!/,
    );
    assert.match(
      schema,
      /odometerReadings\(cursor: String, limit: Int, motorcycleId: ID!\)/,
    );
    assert.match(
      schema,
      /maintenanceSchedule\(cursor: String, limit: Int, motorcycleId: ID!\)/,
    );
    assert.match(
      schema,
      /completeMaintenance\(input: CompleteMaintenanceInput!\)/,
    );
    assert.match(
      schema,
      /createMaintenanceTemplate\(idempotencyKey: String, input: MaintenanceRuleInput!\)/,
    );
    assert.match(
      schema,
      /updateMaintenanceTemplate\(id: ID!, idempotencyKey: String, input: UpdateMaintenanceRuleInput!\)/,
    );
    assert.match(
      schema,
      /deleteMaintenanceTemplate\(id: ID!, idempotencyKey: String\)/,
    );
    assert.deepEqual(await (await fetch(`${url}/health`)).json(), {
      status: "ok",
    });
    const result = await graphql(url, "{ motorcyclesList { id } }", "rider");
    assert.equal(result.errors[0].extensions.code, "UNAUTHENTICATED");
    assert.equal(result.errors[0].message, "Authentication required");
    const invalid = await graphql(url, "{ nonexistent }");
    assert.equal(invalid.errors[0].extensions.code, "BAD_USER_INPUT");
    assert.equal((await fetch(`${url}/ready`)).status, 503);
    process.env.AUTH_MODE = "mock";
    const unavailable = await graphql(
      url,
      "{ motorcyclesList { id } }",
      "rider",
    );
    assert.equal(unavailable.errors[0].message, "Internal server error");
    assert.equal(
      unavailable.errors[0].extensions.code,
      "INTERNAL_SERVER_ERROR",
    );
    process.env.NODE_ENV = "production";
    const rejected = await graphql(url, "{ motorcyclesList { id } }", "rider");
    assert.equal(rejected.errors[0].extensions.code, "UNAUTHENTICATED");
  } finally {
    await app.close();
  }
});

test(
  "GraphQL validates inputs and isolates users across requests",
  {
    skip:
      !process.env.TEST_DATABASE_URL &&
      "Set TEST_DATABASE_URL to a dedicated test database",
  },
  async () => {
    process.env.NODE_ENV = "development";
    process.env.AUTH_MODE = "mock";
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
    const pool = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
    });
    const a = `a_${randomUUID().replaceAll("-", "")}`;
    const b = `b_${randomUUID().replaceAll("-", "")}`;
    let app;
    try {
      await migrate(drizzle(pool), {
        migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
      });
      const started = await server();
      app = started.app;
      const url = started.url;
      assert.equal((await fetch(`${url}/ready`)).status, 200);
      assert.equal(
        (await graphql(url, "{ motorcyclesList { id } }")).errors[0].extensions
          .code,
        "UNAUTHENTICATED",
      );

      await test(
        "keyed GraphQL mutations reconcile and isolate owners",
        {
          skip:
            !process.env.TEST_DATABASE_URL &&
            "Set TEST_DATABASE_URL to a dedicated test database",
        },
        async () => {
          process.env.NODE_ENV = "development";
          process.env.AUTH_MODE = "mock";
          process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
          const pool = new pg.Pool({
            connectionString: process.env.TEST_DATABASE_URL,
          });
          const a = `a_${randomUUID().replaceAll("-", "")}`;
          const b = `b_${randomUUID().replaceAll("-", "")}`;
          let app;
          try {
            await migrate(drizzle(pool), {
              migrationsFolder: fileURLToPath(
                new URL("../drizzle", import.meta.url),
              ),
            });
            const started = await server();
            app = started.app;
            const url = started.url;
            const create = `mutation($key: String!, $input: CreateMotorcycleInput!) {
              createMotorcycle(idempotencyKey: $key, input: $input) { id name }
            }`;
            const variables = {
              key: "shared-key",
              input: { name: "  Bike  " },
            };
            const [first, duplicate] = await Promise.all([
              graphql(url, create, a, variables),
              graphql(url, create, a, variables),
            ]);
            assert.deepEqual(first.data, duplicate.data);
            const bikeId = first.data.createMotorcycle.id;
            const replay = await graphql(url, create, a, {
              ...variables,
              input: { name: "Bike", vin: null },
            });
            assert.equal(replay.data.createMotorcycle.id, bikeId);
            const conflict = await graphql(url, create, a, {
              ...variables,
              input: { name: "Other" },
            });
            assert.equal(
              conflict.errors[0].extensions.code,
              "IDEMPOTENCY_CONFLICT",
            );
            const status = `query($operation: String!, $key: String!) {
              mutationStatus(operation: $operation, key: $key) { state result }
            }`;
            const statusVariables = {
              operation: "createMotorcycle",
              key: "shared-key",
            };
            const own = (await graphql(url, status, a, statusVariables)).data
              .mutationStatus;
            assert.equal(own.state, "COMMITTED");
            assert.equal(JSON.parse(own.result).id, bikeId);
            assert.deepEqual(
              (await graphql(url, status, b, statusVariables)).data
                .mutationStatus,
              {
                state: "NOT_FOUND",
                result: null,
              },
            );
            const other = await graphql(url, create, b, variables);
            assert.notEqual(other.data.createMotorcycle.id, bikeId);

            const add = `mutation($key: String!, $input: CreateOdometerReadingInput!) {
              addOdometerReading(idempotencyKey: $key, input: $input) { id kilometers }
            }`;
            const reading = {
              key: "reading-key",
              input: {
                motorcycleId: bikeId,
                kilometers: 123,
                recordedAt: "2025-01-01T00:00:00Z",
              },
            };
            const [readingA, readingB] = await Promise.all([
              graphql(url, add, a, reading),
              graphql(url, add, a, reading),
            ]);
            assert.deepEqual(readingA.data, readingB.data);
            assert.equal(
              (
                await pool.query(
                  "select count(*)::int as count from odometer_readings where motorcycle_id = $1",
                  [bikeId],
                )
              ).rows[0].count,
              1,
            );
            const correct = `mutation($key: String!, $input: CorrectOdometerReadingInput!) {
              correctOdometerReading(idempotencyKey: $key, input: $input) { id correctionOfId }
            }`;
            const correction = {
              key: "correction-key",
              input: {
                readingId: readingA.data.addOdometerReading.id,
                kilometers: 124,
                recordedAt: "2025-01-01T00:00:00Z",
                reason: "Correction",
              },
            };
            const correctionA = await graphql(url, correct, a, correction);
            const correctionB = await graphql(url, correct, a, correction);
            assert.deepEqual(correctionA.data, correctionB.data);
            assert.equal(
              correctionA.data.correctOdometerReading.correctionOfId,
              correction.input.readingId,
            );
            assert.equal(
              (
                await pool.query(
                  "select count(*)::int as count from odometer_readings where motorcycle_id = $1",
                  [bikeId],
                )
              ).rows[0].count,
              2,
            );
          } finally {
            if (app) await app.close();
            await pool.query("delete from users where subject = any($1)", [
              [`development:${a}`, `development:${b}`],
            ]);
            await pool.end();
          }
        },
      );
      assert.equal(
        (await graphql(url, "{ motorcyclesList { id } }", "invalid subject"))
          .errors[0].extensions.code,
        "UNAUTHENTICATED",
      );
      const create = `mutation($input: CreateMotorcycleInput!) {
        createMotorcycle(input: $input) { id name }
      }`;
      const invalid = await graphql(url, create, a, { input: { name: " " } });
      assert.equal(invalid.errors[0].extensions.code, "BAD_USER_INPUT");
      const forged = await graphql(url, create, a, {
        input: { name: "Bike", ownerId: "other" },
      });
      assert.equal(forged.errors[0].extensions.code, "BAD_USER_INPUT");
      const created = await graphql(url, create, a, {
        input: { name: "Bike" },
      });
      assert.equal(created.data.createMotorcycle.name, "Bike");
      const id = created.data.createMotorcycle.id;
      const disposable = await graphql(url, create, a, {
        input: { name: "Disposable bike" },
      });
      const deleteMotorcycle = `mutation($id: ID!) { deleteMotorcycle(id: $id) }`;
      assert.equal(
        (
          await graphql(url, deleteMotorcycle, b, {
            id: disposable.data.createMotorcycle.id,
          })
        ).data.deleteMotorcycle,
        false,
      );
      assert.equal(
        (
          await graphql(url, deleteMotorcycle, a, {
            id: disposable.data.createMotorcycle.id,
          })
        ).data.deleteMotorcycle,
        true,
      );
      const query = `query($id: ID!) {
        one: motorcycle(id: $id) { id name }
        two: motorcycle(id: $id) { id name }
        motorcyclesList { id }
      }`;
      const own = await graphql(url, query, a, { id });
      assert.equal(own.data.one.id, id);
      assert.equal(own.data.two.id, id);
      assert.equal(own.data.motorcyclesList.length, 1);
      const other = await graphql(url, query, b, { id });
      assert.equal(other.data.one, null);
      assert.equal(other.data.two, null);
      assert.deepEqual(other.data.motorcyclesList, []);
      const secondCreated = await graphql(url, create, a, {
        input: { name: "Second bike" },
      });
      const pagedQuery = `query($limit: Int, $cursor: String) {
        motorcyclesList(limit: $limit, cursor: $cursor) { id cursor }
      }`;
      const firstPage = await graphql(url, pagedQuery, a, { limit: 1 });
      assert.equal(firstPage.data.motorcyclesList.length, 1);
      assert.ok(firstPage.data.motorcyclesList[0].cursor);
      const secondPage = await graphql(url, pagedQuery, a, {
        limit: 1,
        cursor: firstPage.data.motorcyclesList[0].cursor,
      });
      assert.equal(secondPage.data.motorcyclesList.length, 1);
      assert.notEqual(
        secondPage.data.motorcyclesList[0].id,
        firstPage.data.motorcyclesList[0].id,
      );
      const invalidPage = await graphql(
        url,
        "{ motorcyclesList(limit: 101) { id } }",
        a,
      );
      assert.equal(invalidPage.errors[0].extensions.code, "BAD_USER_INPUT");
      assert.equal(
        (
          await graphql(url, deleteMotorcycle, a, {
            id: secondCreated.data.createMotorcycle.id,
          })
        ).data.deleteMotorcycle,
        true,
      );
      const malformed = await graphql(url, query, a, { id: "invalid" });
      assert.equal(malformed.errors[0].extensions.code, "BAD_USER_INPUT");
      const users = await pool.query(
        "select id, subject from users where subject = any($1)",
        [[`development:${a}`, `development:${b}`]],
      );
      const userId = (user) =>
        users.rows.find((row) => row.subject === `development:${user}`).id;
      const service = app.get(MotorcyclesService);
      assert.equal((await service.get({ userId: userId(a) }, id)).id, id);
      assert.equal(await service.get({ userId: userId(b) }, id), null);
      await assert.rejects(service.create({ userId: userId(a) }, " "));
      assert.throws(() => service.list({ userId: "invalid" }));

      const update = `mutation($id: ID!, $input: UpdateMotorcycleInput!) {
        updateMotorcycle(id: $id, input: $input) { id name vin archivedAt }
      }`;
      const updated = await graphql(url, update, a, {
        id,
        input: { name: "Updated bike", vin: "TEST-VIN" },
      });
      assert.equal(updated.data.updateMotorcycle.name, "Updated bike");
      assert.equal(updated.data.updateMotorcycle.vin, "TEST-VIN");
      const emptyUpdate = await graphql(url, update, a, { id, input: {} });
      assert.equal(emptyUpdate.errors[0].extensions.code, "BAD_USER_INPUT");
      const invalidUpdate = await graphql(url, update, a, {
        id,
        input: { name: " " },
      });
      assert.equal(invalidUpdate.errors[0].extensions.code, "BAD_USER_INPUT");
      const forbiddenUpdate = await graphql(url, update, b, {
        id,
        input: { name: "Stolen bike" },
      });
      assert.equal(forbiddenUpdate.data.updateMotorcycle, null);
      const archive = `mutation($id: ID!) {
        archiveMotorcycle(id: $id) { id archivedAt }
      }`;
      assert.equal(
        (await graphql(url, archive, b, { id })).data.archiveMotorcycle,
        null,
      );
      const archived = await graphql(url, archive, a, { id });
      assert.ok(archived.data.archiveMotorcycle.archivedAt);
      assert.deepEqual(
        (await graphql(url, "{ motorcyclesList { id } }", a)).data
          .motorcyclesList,
        [],
      );
      assert.equal(
        (
          await graphql(
            url,
            "{ motorcyclesList(includeArchived: true) { id } }",
            a,
          )
        ).data.motorcyclesList.length,
        1,
      );
      const restore = `mutation($id: ID!) {
        restoreMotorcycle(id: $id) { id archivedAt }
      }`;
      assert.equal(
        (await graphql(url, restore, a, { id })).data.restoreMotorcycle
          .archivedAt,
        null,
      );

      const addReading = `mutation($input: CreateOdometerReadingInput!) {
        addOdometerReading(input: $input) {
          id motorcycleId kilometers recordedAt correctionOfId correctionReason
        }
      }`;
      const reading = await graphql(url, addReading, a, {
        input: {
          motorcycleId: id,
          kilometers: 1200,
          recordedAt: "2025-01-01T00:00:00Z",
        },
      });
      const readingId = reading.data.addOdometerReading.id;
      assert.equal(reading.data.addOdometerReading.kilometers, 1200);
      assert.equal(
        (await graphql(url, deleteMotorcycle, a, { id })).data.deleteMotorcycle,
        false,
      );
      assert.equal(
        (
          await graphql(url, addReading, b, {
            input: {
              motorcycleId: id,
              kilometers: 1200,
              recordedAt: "2025-01-01T00:00:00Z",
            },
          })
        ).data.addOdometerReading,
        null,
      );
      const correctReading = `mutation($input: CorrectOdometerReadingInput!) {
        correctOdometerReading(input: $input) {
          id motorcycleId kilometers correctionOfId correctionReason
        }
      }`;
      const correction = await graphql(url, correctReading, a, {
        input: {
          readingId,
          kilometers: 1250,
          recordedAt: "2025-01-01T00:00:00Z",
          reason: "Corrected transcription",
        },
      });
      assert.equal(
        correction.data.correctOdometerReading.correctionOfId,
        readingId,
      );
      assert.equal(
        correction.data.correctOdometerReading.correctionReason,
        "Corrected transcription",
      );
      const history = await graphql(
        url,
        `
          query ($motorcycleId: ID!) {
            odometerReadings(motorcycleId: $motorcycleId) {
              id
              kilometers
              correctionOfId
              correctionReason
            }
          }
        `,
        a,
        { motorcycleId: id },
      );
      assert.deepEqual(
        history.data.odometerReadings.map((item) => item.id),
        [readingId, correction.data.correctOdometerReading.id],
      );
      assert.equal(history.data.odometerReadings[0].kilometers, 1200);
      assert.deepEqual(
        (
          await graphql(
            url,
            `
              query ($motorcycleId: ID!) {
                odometerReadings(motorcycleId: $motorcycleId) {
                  id
                }
              }
            `,
            b,
            { motorcycleId: id },
          )
        ).data.odometerReadings,
        [],
      );
      assert.equal(
        (
          await graphql(url, correctReading, b, {
            input: {
              readingId,
              kilometers: 2000,
              recordedAt: "2025-01-01T00:00:00Z",
              reason: "Not owner",
            },
          })
        ).data.correctOdometerReading,
        null,
      );
      const createRule = `mutation($input: MaintenanceRuleInput!) {
        createMaintenanceTemplate(input: $input) {
          id name intervalKm intervalMonths
        }
      }`;
      const missingInterval = await graphql(url, createRule, a, {
        input: { name: "Unspecified service" },
      });
      assert.equal(missingInterval.errors[0].extensions.code, "BAD_USER_INPUT");
      const invalidInterval = await graphql(url, createRule, a, {
        input: { name: "Invalid service", intervalKm: 0 },
      });
      assert.equal(invalidInterval.errors[0].extensions.code, "BAD_USER_INPUT");
      const rule = await graphql(url, createRule, a, {
        input: { name: "Oil service", intervalKm: 5000, intervalMonths: 12 },
      });
      const ruleId = rule.data.createMaintenanceTemplate.id;
      assert.equal(rule.data.createMaintenanceTemplate.intervalKm, 5000);
      const updateRule = `mutation($id: ID!, $input: UpdateMaintenanceRuleInput!) {
        updateMaintenanceTemplate(id: $id, input: $input) {
          id intervalKm intervalMonths
        }
      }`;
      const override = await graphql(url, updateRule, a, {
        id: ruleId,
        input: { intervalKm: 6000 },
      });
      assert.equal(override.data.updateMaintenanceTemplate.intervalKm, 6000);
      assert.equal(override.data.updateMaintenanceTemplate.intervalMonths, 12);
      const invalidOverride = await graphql(url, updateRule, a, {
        id: ruleId,
        input: { intervalKm: null, intervalMonths: null },
      });
      assert.equal(invalidOverride.errors[0].extensions.code, "BAD_USER_INPUT");
      assert.equal(
        (
          await graphql(url, updateRule, b, {
            id: ruleId,
            input: { intervalKm: 100 },
          })
        ).data.updateMaintenanceTemplate,
        null,
      );
      const complete = `mutation($input: CompleteMaintenanceInput!) {
        completeMaintenance(input: $input) {
          id motorcycleId templateId description performedAt kilometers
        }
      }`;
      const completion = await graphql(url, complete, a, {
        input: {
          motorcycleId: id,
          templateId: ruleId,
          description: "Oil and filter",
          performedAt: "2025-01-01T00:30:00-05:00",
          kilometers: 1250,
        },
      });
      assert.equal(
        completion.data.completeMaintenance.performedAt,
        "2025-01-01T05:30:00.000Z",
      );
      await test("maintenance rule mutations reconcile with isolated history", async () => {
        const create = `mutation($key: String!, $input: MaintenanceRuleInput!) {
          createMaintenanceTemplate(idempotencyKey: $key, input: $input) { id name intervalKm intervalMonths }
        }`;
        const createVariables = {
          key: "rule-create",
          input: { name: "  Chain service  ", intervalKm: 1000 },
        };
        const [first, concurrent] = await Promise.all([
          graphql(url, create, a, createVariables),
          graphql(url, create, a, createVariables),
        ]);
        assert.deepEqual(first.data, concurrent.data);
        const newId = first.data.createMaintenanceTemplate.id;
        const replay = await graphql(url, create, a, {
          ...createVariables,
          input: {
            name: "Chain service",
            intervalKm: 1000,
            intervalMonths: null,
          },
        });
        assert.deepEqual(replay.data, first.data);
        const conflict = await graphql(url, create, a, {
          ...createVariables,
          input: { name: "Different", intervalKm: 1000 },
        });
        assert.equal(
          conflict.errors[0].extensions.code,
          "IDEMPOTENCY_CONFLICT",
        );
        const status = `query($operation: String!, $key: String!) {
          mutationStatus(operation: $operation, key: $key) { state result }
        }`;
        const statusVariables = {
          operation: "createMaintenanceTemplate",
          key: "rule-create",
        };
        const ownStatus = (await graphql(url, status, a, statusVariables)).data
          .mutationStatus;
        assert.equal(ownStatus.state, "COMMITTED");
        assert.equal(JSON.parse(ownStatus.result).id, newId);
        assert.equal(
          (await graphql(url, status, b, statusVariables)).data.mutationStatus
            .state,
          "NOT_FOUND",
        );
        const other = await graphql(url, create, b, createVariables);
        assert.notEqual(other.data.createMaintenanceTemplate.id, newId);

        const update = `mutation($id: ID!, $key: String!, $input: UpdateMaintenanceRuleInput!) {
          updateMaintenanceTemplate(id: $id, idempotencyKey: $key, input: $input) { id name intervalKm intervalMonths }
        }`;
        const updateVariables = {
          id: newId,
          key: "rule-update",
          input: { intervalMonths: 6 },
        };
        const updated = await graphql(url, update, a, updateVariables);
        assert.equal(updated.data.updateMaintenanceTemplate.intervalMonths, 6);
        assert.deepEqual(
          (await graphql(url, update, a, updateVariables)).data,
          updated.data,
        );
        assert.equal(
          (
            await graphql(url, update, a, {
              ...updateVariables,
              input: { intervalMonths: 7 },
            })
          ).errors[0].extensions.code,
          "IDEMPOTENCY_CONFLICT",
        );
        assert.equal(
          (
            await graphql(url, update, b, {
              ...updateVariables,
              key: "foreign-update",
            })
          ).data.updateMaintenanceTemplate,
          null,
        );
        const rejected = await graphql(url, update, a, {
          id: newId,
          key: "invalid-intervals",
          input: { intervalKm: null, intervalMonths: null },
        });
        assert.equal(
          rejected.errors[0].extensions.code,
          "MUTATION_OUTCOME_UNKNOWN",
        );
        assert.equal(
          (
            await graphql(url, status, a, {
              operation: "updateMaintenanceTemplate",
              key: "invalid-intervals",
            })
          ).data.mutationStatus.state,
          "NOT_FOUND",
        );

        const remove = `mutation($id: ID!, $key: String!) {
          deleteMaintenanceTemplate(id: $id, idempotencyKey: $key)
        }`;
        const removeVariables = { id: newId, key: "rule-delete" };
        assert.equal(
          (
            await graphql(url, remove, b, {
              ...removeVariables,
              key: "foreign-delete",
            })
          ).data.deleteMaintenanceTemplate,
          false,
        );
        assert.equal(
          (await graphql(url, remove, a, { id: ruleId, key: "linked-delete" }))
            .data.deleteMaintenanceTemplate,
          false,
        );
        assert.equal(
          (await graphql(url, remove, a, removeVariables)).data
            .deleteMaintenanceTemplate,
          true,
        );
        assert.equal(
          (await graphql(url, remove, a, removeVariables)).data
            .deleteMaintenanceTemplate,
          true,
        );
        assert.equal(
          (await graphql(url, remove, a, { ...removeVariables, id: ruleId }))
            .errors[0].extensions.code,
          "IDEMPOTENCY_CONFLICT",
        );
      });
      const missingOffset = await graphql(url, complete, a, {
        input: {
          motorcycleId: id,
          templateId: ruleId,
          description: "Invalid timestamp",
          performedAt: "2025-01-01T00:30:00",
        },
      });
      assert.equal(missingOffset.errors[0].extensions.code, "BAD_USER_INPUT");
      assert.equal(
        (
          await graphql(url, complete, b, {
            input: {
              motorcycleId: id,
              templateId: ruleId,
              description: "Foreign completion",
              performedAt: "2025-01-01T00:30:00Z",
            },
          })
        ).data.completeMaintenance,
        null,
      );
      const maintenanceHistory = await graphql(
        url,
        `
          query ($motorcycleId: ID!) {
            maintenanceHistory(motorcycleId: $motorcycleId) {
              id
              templateId
              performedAt
              kilometers
            }
          }
        `,
        a,
        { motorcycleId: id },
      );
      assert.equal(maintenanceHistory.data.maintenanceHistory.length, 1);
      assert.deepEqual(
        (
          await graphql(
            url,
            `
              query ($motorcycleId: ID!) {
                maintenanceHistory(motorcycleId: $motorcycleId) {
                  id
                }
              }
            `,
            b,
            { motorcycleId: id },
          )
        ).data.maintenanceHistory,
        [],
      );
      const schedule = await graphql(
        url,
        `
          query ($motorcycleId: ID!) {
            maintenanceSchedule(motorcycleId: $motorcycleId) {
              templateId
              intervalKm
              intervalMonths
              lastPerformedAt
              lastPerformedKilometers
              nextDueAt
              nextDueKilometers
              status
              dueBy
            }
          }
        `,
        a,
        { motorcycleId: id },
      );
      assert.equal(schedule.data.maintenanceSchedule.length, 1);
      assert.equal(schedule.data.maintenanceSchedule[0].intervalKm, 6000);
      assert.equal(
        schedule.data.maintenanceSchedule[0].nextDueKilometers,
        "7250",
      );
      assert.equal(schedule.data.maintenanceSchedule[0].status, "due");
      assert.deepEqual(schedule.data.maintenanceSchedule[0].dueBy, ["time"]);
      assert.equal(
        (
          await graphql(
            url,
            `
              mutation ($id: ID!) {
                deleteMaintenanceTemplate(id: $id)
              }
            `,
            a,
            { id: ruleId },
          )
        ).data.deleteMaintenanceTemplate,
        false,
      );
      assert.deepEqual(
        (
          await graphql(
            url,
            `
              query ($motorcycleId: ID!) {
                maintenanceSchedule(motorcycleId: $motorcycleId) {
                  templateId
                }
              }
            `,
            b,
            { motorcycleId: id },
          )
        ).data.maintenanceSchedule,
        [],
      );
      const invalidReading = await graphql(url, addReading, a, {
        input: {
          motorcycleId: id,
          kilometers: -1,
          recordedAt: "2025-01-01T00:00:00Z",
        },
      });
      assert.equal(invalidReading.errors[0].extensions.code, "BAD_USER_INPUT");
      await graphql(url, archive, a, { id });
      assert.equal(
        (
          await graphql(url, complete, a, {
            input: {
              motorcycleId: id,
              templateId: ruleId,
              description: "Archived bike completion",
              performedAt: "2025-03-01T00:00:00Z",
            },
          })
        ).data.completeMaintenance,
        null,
      );
      assert.equal(
        (
          await graphql(url, addReading, a, {
            input: {
              motorcycleId: id,
              kilometers: 1300,
              recordedAt: "2025-02-01T00:00:00Z",
            },
          })
        ).data.addOdometerReading,
        null,
      );
    } finally {
      if (app) await app.close();
      await pool.query("delete from users where subject = any($1)", [
        [`development:${a}`, `development:${b}`],
      ]);
      await pool.end();
    }
  },
);
