/**
 * Linear's DateTime is "An ISO 8601 timestamp string, returned in UTC, such
 * as `2026-11-06T14:30:00.000Z`" (schema.graphql). Only that exact form, with
 * milliseconds, is read as a version: a coarser value would compare as older
 * than a change made later in the same second, a finer one would be cut to
 * the millisecond a Date keeps, so two versions could read as one, and a day
 * the month does not have would be moved into the next month.
 * https://github.com/linear/linear/blob/b797096f0d5a3a53c88e6203da9b657542e9d776/packages/sdk/src/schema.graphql
 */
const LINEAR_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The time a Linear timestamp names, or undefined for anything not in that form. */
export const readLinearTimestamp = (value: unknown): Date | undefined => {
  if (typeof value !== "string" || !LINEAR_TIMESTAMP.test(value)) return undefined;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value ? time : undefined;
};
