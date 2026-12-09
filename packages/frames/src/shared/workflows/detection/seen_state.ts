/** The run-state key the detect step's checkpoint carries the seen set under. */
export const SEEN_STATE_KEY = 'noemata.seen';

/**
 * Columns of the persisted seen-set table beside the group dimensions: one
 * row per tracked identity, the group-by values under their own typed
 * columns, so the state reads back through `@expr/workflow_state` as a
 * table a user can query. Presence counters follow the alert machine's
 * accrual semantics: occurrence counts count actual runs, and the elapsed
 * sum only accrues across consecutively-present occurrences, so a gap adds
 * no elapsed time.
 */
export const SEEN_STATE_COLUMNS = {
  /** Source time of the identity's earliest sighting (`min(_ts)`). */
  firstSeen: 'first_seen',
  /** Source time of the identity's latest sighting (`max(_ts)`). */
  lastSeen: 'last_seen',
  /** Occurrence timestamp (window end, epoch ms) of the last occurrence the identity was sighted. */
  lastPresentOccurrenceMs: 'last_present_occurrence_ms',
  /** Consecutive occurrences the identity has been present — the appears debounce counter. */
  presentCount: 'present_count',
  /** Elapsed occurrence time over the consecutive presence — the duration-debounce accrual. */
  presentElapsedMs: 'present_elapsed_ms',
  /** Consecutive occurrences the identity has been absent. */
  misses: 'misses',
  /** Whether the identity's appearance has been concluded (recorded, or pre-existing at seed). */
  recorded: 'recorded',
} as const;

/**
 * Columns the seen-set queries carry beside the state: the sightings
 * query's presence marker (a constant, so it reads NULL on the unmatched
 * side of the advance join), and the flag selecting the variant's output
 * rows. The names are reserved for the runtime and never reach the output.
 */
export const SEEN_INTERNAL_COLUMNS = {
  present: 'noemata.internal.seen.present',
  output: 'noemata.internal.seen.output',
} as const;

/**
 * The persisted table's columns in order: the identity columns (the group
 * dimensions, then the carried source values an absent identity's rows
 * still read), then the counters.
 */
export function seenStateColumns(identityColumns: readonly string[]): string[] {
  return [...identityColumns, ...Object.values(SEEN_STATE_COLUMNS)];
}
