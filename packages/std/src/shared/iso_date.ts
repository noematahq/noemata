/**
 * An authored point in time: a calendar date (`2026-10-21`) or a date-time
 * with seconds optional and a `Z` or `±HH:MM` zone (`2026-10-21T09:30:00Z`).
 */
export type ISODate = string;

/** The source of the pattern that an {@link ISODate} matches, for a schema's `pattern`. */
export const ISO_DATE_PATTERN =
  '^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?(Z|[+-]\\d{2}:\\d{2}))?$';

const ISO_DATE = new RegExp(ISO_DATE_PATTERN);

/** Whether `value` matches the {@link ISODate} format and `Date.parse` accepts it. */
export function isISODate(value: string): boolean {
  return ISO_DATE.test(value) && Number.isFinite(Date.parse(value));
}
