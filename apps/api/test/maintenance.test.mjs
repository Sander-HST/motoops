import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateMaintenanceDue } from "../dist/maintenance.js";

const rule = {
  id: "rule-1",
  name: "Oil",
  intervalKm: 5000,
  intervalMonths: 12,
};

test("maintenance schedule is absent until a real completion is recorded", () => {
  const schedule = calculateMaintenanceDue(
    rule,
    [],
    12000,
    new Date("2025-01-01T00:00:00Z"),
  );

  assert.equal(schedule.status, "neverCompleted");
  assert.equal(schedule.nextDueAt, null);
  assert.equal(schedule.nextDueKilometers, null);
  assert.deepEqual(schedule.dueBy, []);
});

test("time and mileage intervals are independently due at their boundaries", () => {
  const completion = {
    templateId: rule.id,
    performedAt: "2025-01-01T00:00:00Z",
    kilometers: 12000,
  };
  const dueByTime = calculateMaintenanceDue(
    rule,
    [completion],
    16999,
    new Date("2026-01-01T00:00:00Z"),
  );
  const dueByMileage = calculateMaintenanceDue(
    rule,
    [completion],
    17000,
    new Date("2025-12-31T23:59:59Z"),
  );

  assert.deepEqual(dueByTime.dueBy, ["time"]);
  assert.deepEqual(dueByMileage.dueBy, ["mileage"]);
  assert.equal(dueByTime.status, "due");
  assert.equal(dueByMileage.status, "due");
});

test("calendar months clamp month-end and normalize offset timestamps", () => {
  const schedule = calculateMaintenanceDue(
    { ...rule, intervalKm: null, intervalMonths: 1 },
    [
      {
        templateId: rule.id,
        performedAt: "2025-01-31T23:30:00-05:00",
        kilometers: null,
      },
    ],
    null,
    new Date("2025-02-28T23:30:00Z"),
  );

  assert.equal(schedule.lastPerformedAt, "2025-02-01T04:30:00.000Z");
  assert.equal(schedule.nextDueAt, "2025-03-01T04:30:00.000Z");
  assert.deepEqual(schedule.dueBy, []);

  const monthEnd = calculateMaintenanceDue(
    { ...rule, intervalKm: null, intervalMonths: 1 },
    [
      {
        templateId: rule.id,
        performedAt: "2025-01-31T12:00:00Z",
        kilometers: null,
      },
    ],
    null,
    new Date("2025-02-28T12:00:00Z"),
  );
  assert.equal(monthEnd.nextDueAt, "2025-02-28T12:00:00.000Z");
  assert.deepEqual(monthEnd.dueBy, ["time"]);
});

test("a rider's updated interval is used without inventing a completion", () => {
  const overridden = { ...rule, intervalKm: 2500, intervalMonths: null };
  const schedule = calculateMaintenanceDue(
    overridden,
    [
      {
        templateId: rule.id,
        performedAt: "2025-01-01T00:00:00Z",
        kilometers: 12000,
      },
    ],
    14500,
    new Date("2025-06-01T00:00:00Z"),
  );

  assert.equal(schedule.intervalKm, 2500);
  assert.equal(schedule.nextDueKilometers, 14500);
  assert.deepEqual(schedule.dueBy, ["mileage"]);
});

test("maximum supported intervals remain representable", () => {
  const completed = [
    {
      templateId: rule.id,
      performedAt: "2025-01-01T00:00:00Z",
      kilometers: 2147483647,
    },
  ];
  const schedule = calculateMaintenanceDue(
    { ...rule, intervalKm: 2147483647, intervalMonths: 12000 },
    completed,
    2147483647,
    new Date("2025-01-02T00:00:00Z"),
  );

  assert.equal(schedule.nextDueKilometers, 4294967294);
  assert.equal(schedule.nextDueAt, "3025-01-01T00:00:00.000Z");
  const unsupportedLegacyRule = calculateMaintenanceDue(
    { ...rule, intervalKm: null, intervalMonths: 2147483647 },
    completed,
    null,
    new Date("2025-01-02T00:00:00Z"),
  );
  assert.equal(unsupportedLegacyRule.status, "needsInterval");
  assert.equal(unsupportedLegacyRule.nextDueAt, null);
});

test("legacy rule without an interval is surfaced as incomplete", () => {
  const schedule = calculateMaintenanceDue(
    { ...rule, intervalKm: null, intervalMonths: null },
    [],
    null,
    new Date("2025-01-01T00:00:00Z"),
  );

  assert.equal(schedule.status, "needsInterval");
  assert.equal(schedule.nextDueAt, null);
  assert.equal(schedule.nextDueKilometers, null);
});
