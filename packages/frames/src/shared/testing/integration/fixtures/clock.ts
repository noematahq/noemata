/**
 * Fixed clock for the integration suite. Every timestamp is derived from
 * these constants so the dataset, the query time ranges, and the expected
 * bucket grids all line up deterministically — there is no reliance on
 * wall-clock `Date.now()` anywhere in the suite.
 */

/** Start of the canonical window: 2026-01-01T00:00:00.000Z (unix ms). */
export const WINDOW_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

/** Canonical window length: exactly one hour. */
export const WINDOW_DURATION_MS = 60 * 60 * 1000;

/** Exclusive end of the canonical window (unix ms). */
export const WINDOW_END_MS = WINDOW_START_MS + WINDOW_DURATION_MS;

/** One minute in milliseconds — a convenient step unit for fixtures. */
export const MINUTE_MS = 60 * 1000;
