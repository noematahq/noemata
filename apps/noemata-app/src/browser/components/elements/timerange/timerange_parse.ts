import * as chrono from 'chrono-node';
import { DISPLAY_TIMEZONE } from '@noemata/std/timerange/timerange_types.ts';

/**
 * How chrono reads a wall clock the text does not zone: in
 * {@link DISPLAY_TIMEZONE}, the zone the picker renders its inputs in, so
 * retyping the value shown gives back the instant it was shown for. Text that
 * names a zone (`14:00 UTC`, an ISO string with an offset) keeps that zone.
 */
function parsingReference(referenceDate: Date | undefined): chrono.ParsingReference {
  return { instant: referenceDate ?? new Date(), timezone: DISPLAY_TIMEZONE };
}

/**
 * Parses a natural language date/time string using chrono-node.
 * Returns the parsed `Date`, or `null` if the input is not parseable.
 */
export function parseTimeInput(input: string, referenceDate?: Date): Date | null {
  const results = chrono.parse(input, parsingReference(referenceDate), { forwardDate: false });

  if (results.length === 0) {
    return null;
  }

  return results[0].start.date();
}

/**
 * Parses a natural language string and returns both start and end if available.
 * If only start is found, `end` is `null`.
 */
export function parseTimeRangeInput(
  input: string,
  referenceDate?: Date,
): { start: Date; end: Date | null } | null {
  const results = chrono.parse(input, parsingReference(referenceDate), { forwardDate: false });

  if (results.length === 0) {
    return null;
  }

  const result = results[0];
  const start = result.start.date();
  const end = result.end ? result.end.date() : null;

  return { start, end };
}
