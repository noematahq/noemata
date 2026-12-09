/** One planning decision of `tryInMemoryQuery`: the statement ran in memory, or went to the database for `reason`. */
export type InMemoryPlannerDecision =
  | { in_memory: 'accepted'; sql: string }
  | { in_memory: 'refused'; reason: string; sql: string; database_tables: readonly string[] };

/**
 * Test hook for planning decisions. Production leaves the hook unset. The
 * ClickHouse integration setup records decisions for each file's refusal check.
 */
export const inMemoryPlannerObserver: {
  current: ((decision: InMemoryPlannerDecision) => void) | null;
} = { current: null };
