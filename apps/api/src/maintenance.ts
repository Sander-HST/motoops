export const MAX_INTERVAL_MONTHS = 12000;

type MaintenanceRule = {
  id: string;
  name: string;
  intervalKm: number | null;
  intervalMonths: number | null;
};

type MaintenanceCompletion = {
  templateId: string | null;
  performedAt: Date | string;
  kilometers: number | null;
  createdAt?: Date | string;
};

function date(value: Date | string) {
  const parsed = value instanceof Date ? new Date(value) : new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new RangeError("Invalid date");
  return parsed;
}

function addCalendarMonths(value: Date, months: number) {
  const year = value.getUTCFullYear();
  const month = value.getUTCMonth() + months;
  const targetYear = year + Math.floor(month / 12);
  const targetMonth = ((month % 12) + 12) % 12;
  const day = Math.min(
    value.getUTCDate(),
    new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate(),
  );
  const result = new Date(value);
  result.setUTCFullYear(targetYear, targetMonth, day);
  return result;
}

export function calculateMaintenanceDue(
  rule: MaintenanceRule,
  completions: MaintenanceCompletion[],
  currentKilometers: number | null,
  asOf: Date,
) {
  const completed = completions
    .map((entry) => ({
      ...entry,
      date: date(entry.performedAt),
      creationTime: entry.createdAt ? date(entry.createdAt).getTime() : 0,
    }))
    .filter((entry) => entry.templateId === rule.id)
    .filter((entry) => entry.date <= asOf)
    .sort(
      (a, b) =>
        b.date.getTime() - a.date.getTime() || b.creationTime - a.creationTime,
    )[0];

  const intervalMonths =
    rule.intervalMonths !== null && rule.intervalMonths <= MAX_INTERVAL_MONTHS
      ? rule.intervalMonths
      : null;

  if (rule.intervalKm === null && intervalMonths === null) {
    return {
      templateId: rule.id,
      name: rule.name,
      intervalKm: null,
      intervalMonths: null,
      lastPerformedAt: completed?.date.toISOString() ?? null,
      lastPerformedKilometers: completed?.kilometers ?? null,
      nextDueAt: null,
      nextDueKilometers: null,
      status: "needsInterval",
      dueBy: [],
    };
  }

  if (!completed) {
    return {
      templateId: rule.id,
      name: rule.name,
      intervalKm: rule.intervalKm,
      intervalMonths: rule.intervalMonths,
      lastPerformedAt: null,
      lastPerformedKilometers: null,
      nextDueAt: null,
      nextDueKilometers: null,
      status: "neverCompleted",
      dueBy: [],
    };
  }

  const nextDueAt =
    intervalMonths === null
      ? null
      : addCalendarMonths(completed.date, intervalMonths);
  const lastPerformedKilometers = completed.kilometers;
  const nextDueKilometers =
    rule.intervalKm === null || lastPerformedKilometers === null
      ? null
      : lastPerformedKilometers + rule.intervalKm;
  const dueBy: string[] = [];
  if (nextDueAt && asOf >= nextDueAt) dueBy.push("time");
  if (
    nextDueKilometers !== null &&
    currentKilometers !== null &&
    currentKilometers >= nextDueKilometers
  ) {
    dueBy.push("mileage");
  }

  return {
    templateId: rule.id,
    name: rule.name,
    intervalKm: rule.intervalKm,
    intervalMonths: rule.intervalMonths,
    lastPerformedAt: completed.date.toISOString(),
    lastPerformedKilometers,
    nextDueAt: nextDueAt?.toISOString() ?? null,
    nextDueKilometers,
    status: dueBy.length ? "due" : "scheduled",
    dueBy,
  };
}
