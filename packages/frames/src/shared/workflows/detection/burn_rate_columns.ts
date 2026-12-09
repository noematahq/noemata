/** Columns of the synthesized burn-rate evaluation, the surface an authored predicate reads. */
export const BURN_RATE_COLUMNS = {
  /** The current burn: the highest long-window burn across the lattice pairs. */
  value: 'value',
  /** The fraction of the SLO window's budget still unspent (1 = untouched, 0 = exhausted, negative = overspent). */
  budgetRemaining: 'budget_remaining',
  /**
   * The instant the budget runs out at the current burn, as a timestamp:
   * the occurrence end once the budget is spent, NULL while nothing burns
   * or when the projection lies past the year 2299.
   */
  exhaustsAt: 'exhausts_at',
} as const;

/**
 * The per-pair burn columns, fastest (most severe) pair first:
 * `burn_long_1`/`burn_short_1` … `burn_long_4`/`burn_short_4`.
 */
export const BURN_RATE_PAIR_COLUMNS = [1, 2, 3, 4].map((pair) => ({
  long: `burn_long_${pair}`,
  short: `burn_short_${pair}`,
}));

/** Every column the evaluation row carries beside the group dimensions, in output order. */
export const BURN_RATE_SYNTHESIZED_COLUMNS: readonly string[] = [
  ...BURN_RATE_PAIR_COLUMNS.flatMap((pair) => [pair.long, pair.short]),
  BURN_RATE_COLUMNS.value,
  BURN_RATE_COLUMNS.budgetRemaining,
  BURN_RATE_COLUMNS.exhaustsAt,
];

/** The prefix of every column internal to the evaluation statement; a group dimension may not use it. */
export const BURN_RATE_INTERNAL_PREFIX = 'noemata.internal.burn_rate.';

/**
 * The internal column carrying one reading's counts or validity, by the
 * reading's index. The window of a reading is a value of its level, so the
 * column names are equal for every lattice.
 */
export function burnRateReadingColumn(kind: 'good' | 'total' | 'valid', reading: number): string {
  return `${BURN_RATE_INTERNAL_PREFIX}${kind}_${reading}`;
}

/** The internal column carrying the SLO window's burn, which `budget_remaining` is one minus. */
export const BURN_RATE_SLO_BURN_COLUMN = `${BURN_RATE_INTERNAL_PREFIX}burn_slo`;

/** The relation aliases of the evaluation statement's join levels. */
export const BURN_RATE_JOIN_ALIASES = { left: 'lhs', right: 'rhs' } as const;

/** Whether every window has valid SLI counts, encoded as 0 or 1. */
export const BURN_RATE_VALID_COLUMN = `${BURN_RATE_INTERNAL_PREFIX}valid`;
