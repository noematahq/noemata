import { q, type QueryBuilder } from '@noemata/sql/query_node.ts';
import type {
  ComposedEmitKind,
  ComposedMetricValue,
  ComposedEmitWhere,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import {
  DETECTOR_ATTRIBUTE_PREFIXES,
  detectorAttributeName,
} from '../records/detection_attributes.ts';
import { BURN_RATE_COLUMNS, BURN_RATE_PAIR_COLUMNS } from './burn_rate_columns.ts';
import {
  BURN_RATE_PAIR_READINGS,
  BURN_RATE_READING_COUNT,
  type BurnRateLattice,
} from './burn_rate_lattice.ts';

const BURN_RATE_METRIC_NAMES = {
  window: DETECTOR_ATTRIBUTE_PREFIXES.burn_rate,
  max: detectorAttributeName('burn_rate', 'max'),
  budgetRemaining: detectorAttributeName('burn_rate', 'budget_remaining'),
} as const;
const BURN_RATE_WINDOW_ATTRIBUTE = detectorAttributeName('burn_rate', 'window_seconds');

/** The value and the finite-number filter of a gauge of the column `column`. */
interface GaugeReads {
  readonly value: ComposedMetricValue;
  readonly where: ComposedEmitWhere;
}

/** The {@link GaugeReads} of `column`. */
function gaugeReads(build: QueryBuilder, column: string): GaugeReads {
  return Object.freeze({
    value: Object.freeze({ identifier: column }),
    where: Object.freeze({ expression: build.isFiniteNumber(build.ident(column)) }),
  });
}

/** A gauge of `reads` without attributes, a module constant. */
function constantGauge(name: string, reads: GaugeReads): ComposedEmitKind {
  return Object.freeze({
    metric_gauge: Object.freeze({ name, unit: '1', value: reads.value, where: reads.where }),
  });
}

/**
 * The reading of each trailing window that a pair reads, ascending, with the
 * column of its burn: the last pair burn that reads it. Readings that two
 * pairs share burn equally, so either column measures the window.
 */
const WINDOW_GAUGES = windowGauges(q.cached);

/** {@link WINDOW_GAUGES}. */
function windowGauges(build: QueryBuilder): Array<{ reading: number; reads: GaugeReads }> {
  const columns = new Array<string | undefined>(BURN_RATE_READING_COUNT).fill(undefined);
  BURN_RATE_PAIR_READINGS.forEach(({ long, short }, index) => {
    columns[long] = BURN_RATE_PAIR_COLUMNS[index]!.long;
    columns[short] = BURN_RATE_PAIR_COLUMNS[index]!.short;
  });
  return columns.flatMap((column, reading) =>
    column === undefined ? [] : [{ reading, reads: gaugeReads(build, column) }],
  );
}

const MAX_GAUGE = constantGauge(
  BURN_RATE_METRIC_NAMES.max,
  gaugeReads(q.cached, BURN_RATE_COLUMNS.value),
);
const BUDGET_REMAINING_GAUGE = constantGauge(
  BURN_RATE_METRIC_NAMES.budgetRemaining,
  gaugeReads(q.cached, BURN_RATE_COLUMNS.budgetRemaining),
);

/**
 * Each distinct trailing window of a pair is one series; aggregate burn and
 * remaining budget are separate quantities. The reads of every gauge are
 * module constants, and a window gauge adds the window of `lattice` as a
 * literal attribute, which enters no statement.
 */
export function burnRateMetricEmits(lattice: BurnRateLattice): ComposedEmitKind[] {
  return [
    ...WINDOW_GAUGES.map(({ reading, reads }): ComposedEmitKind => ({
      metric_gauge: {
        name: BURN_RATE_METRIC_NAMES.window,
        unit: '1',
        value: reads.value,
        where: reads.where,
        attributes: {
          [BURN_RATE_WINDOW_ATTRIBUTE]: { literal: lattice.readings[reading]! / 1000 },
        },
      },
    })),
    MAX_GAUGE,
    BUDGET_REMAINING_GAUGE,
  ];
}
