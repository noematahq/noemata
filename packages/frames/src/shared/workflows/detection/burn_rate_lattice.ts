import type { AlertLevel } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import { parseWorkflowDuration } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import type { AlertStateDefinition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { ResolvedDetectionBurnRate } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { detectionGroupNames } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  DETECTION_KIND_COLUMN,
  DETECTION_LEVEL_COLUMN,
  validateGroupNames,
} from './detection_columns.ts';
import {
  BURN_RATE_INTERNAL_PREFIX,
  BURN_RATE_PAIR_COLUMNS,
  BURN_RATE_SYNTHESIZED_COLUMNS,
} from './burn_rate_columns.ts';

/**
 * The default multi-window lattice at a 30-day SLO window (the SRE
 * workbook's): each pair's long window scales linearly with the authored
 * window, and its short window is 1/12th of the long.
 */
const BASE_WINDOW_MS = 30 * 86_400_000;
const MIN_WINDOW_MS = 86_400_000;
const SHORT_DIVISOR = 12;
const BASE_PAIRS: ReadonlyArray<{ level: AlertLevel; factor: number; longMs: number }> = [
  { level: 'critical', factor: 14.4, longMs: 3_600_000 },
  { level: 'critical', factor: 6, longMs: 6 * 3_600_000 },
  { level: 'warning', factor: 3, longMs: 24 * 3_600_000 },
  { level: 'warning', factor: 1, longMs: 72 * 3_600_000 },
];

/**
 * The trailing windows that the evaluation reads at the base SLO window,
 * ascending: each distinct long and short window of the pairs, and the SLO
 * window. A lattice reads the same windows at its scale, so every
 * evaluation reads one reading per entry.
 */
const BASE_READINGS_MS: readonly number[] = [
  ...new Set([
    ...BASE_PAIRS.flatMap((pair) => [pair.longMs, pair.longMs / SHORT_DIVISOR]),
    BASE_WINDOW_MS,
  ]),
].sort((left, right) => left - right);

/** The number of readings of every burn-rate evaluation. */
export const BURN_RATE_READING_COUNT = BASE_READINGS_MS.length;

/** The reading of each pair's long and short window, by the index of the pair. */
export const BURN_RATE_PAIR_READINGS: ReadonlyArray<{ long: number; short: number }> =
  BASE_PAIRS.map((pair) => ({
    long: BASE_READINGS_MS.indexOf(pair.longMs),
    short: BASE_READINGS_MS.indexOf(pair.longMs / SHORT_DIVISOR),
  }));

/** The reading of the SLO window. */
export const BURN_RATE_SLO_READING = BASE_READINGS_MS.indexOf(BASE_WINDOW_MS);

/** Levels the default lattice produces, highest first. */
const BURN_RATE_LEVELS: readonly AlertLevel[] = ['critical', 'warning'];

interface BurnRateWindowPair {
  level: AlertLevel;
  /** The burn multiple both windows must reach for this pair to enter its level. */
  factor: number;
  longMs: number;
  shortMs: number;
  longColumn: string;
  shortColumn: string;
}

export interface BurnRateLattice {
  /** The SLO window, in milliseconds. */
  windowMs: number;
  pairs: BurnRateWindowPair[];
  /**
   * The window of each reading in milliseconds, in the order of
   * {@link BASE_READINGS_MS}. A reading that two pairs share reads the
   * window of the first pair.
   */
  readings: number[];
}

/** Derive and validate the multi-window lattice from the authored definition. */
export function burnRateLattice(detection: ResolvedDetectionBurnRate): BurnRateLattice {
  if (!(detection.objective > 0 && detection.objective < 100)) {
    throw new DetectionConfigError(
      `burn_rate.objective must be a percentage strictly between 0 and 100, got ${detection.objective}.`,
    );
  }
  const windowMs = parseWorkflowDuration(detection.window);
  if (windowMs < MIN_WINDOW_MS) {
    throw new DetectionConfigError(
      `burn_rate.window ("${detection.window}") must be at least one day.`,
    );
  }
  const scale = windowMs / BASE_WINDOW_MS;
  const pairs = BASE_PAIRS.map((base, index): BurnRateWindowPair => {
    const longMs = Math.round(base.longMs * scale);
    const columns = BURN_RATE_PAIR_COLUMNS[index]!;
    return {
      level: base.level,
      factor: base.factor,
      longMs,
      shortMs: Math.round(longMs / SHORT_DIVISOR),
      longColumn: columns.long,
      shortColumn: columns.short,
    };
  });
  const readings = new Array<number | undefined>(BURN_RATE_READING_COUNT).fill(undefined);
  readings[BURN_RATE_SLO_READING] = windowMs;
  pairs.forEach((pair, index) => {
    const { long, short } = BURN_RATE_PAIR_READINGS[index]!;
    readings[long] ??= pair.longMs;
    readings[short] ??= pair.shortMs;
  });
  validateBurnRateGroupNames(detectionGroupNames(detection));
  return { windowMs, pairs, readings: readings.map((reading) => reading!) };
}

/**
 * The trailing window of each reading of the evaluation, ascending: every
 * distinct window of the pairs and the SLO window.
 */
export function burnRateEvaluationWindows(lattice: BurnRateLattice): number[] {
  return lattice.readings;
}

/**
 * The alert definition the lattice generates when none is authored: each
 * level enters while any of its pairs has both windows at or above the
 * pair's factor. The predicate text is record vocabulary (`alert.condition`)
 * and the flags query lowers it like an authored predicate.
 */
export function burnRateAlertDefinition(lattice: BurnRateLattice): AlertStateDefinition<string> {
  const levels: AlertStateDefinition<string>['levels'] = {};
  for (const level of BURN_RATE_LEVELS) {
    levels[level] = lattice.pairs
      .filter((pair) => pair.level === level)
      .map(
        (pair) =>
          `(${pair.longColumn} >= ${pair.factor} AND ${pair.shortColumn} >= ${pair.factor})`,
      )
      .join(' OR ');
  }
  return { levels };
}

/**
 * Group dimensions must not collide with the columns the variant computes
 * beside them: the synthesized burn columns, the statement's internal
 * columns, and the machine's appended verdicts.
 */
function validateBurnRateGroupNames(names: readonly string[]): void {
  validateGroupNames(
    names,
    {
      columns: [...BURN_RATE_SYNTHESIZED_COLUMNS, DETECTION_LEVEL_COLUMN, DETECTION_KIND_COLUMN],
      prefixes: [BURN_RATE_INTERNAL_PREFIX],
    },
    'a burn_rate',
  );
}
