import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { q, type QueryIntervalLiteralNode, type QueryIntervalUnit } from './query_node.ts';

const INTERVAL_NODE_UNIT: Record<TimeInterval['unit'], QueryIntervalUnit> = {
  milliseconds: 'millisecond',
  seconds: 'second',
  minutes: 'minute',
  hours: 'hour',
  days: 'day',
  weeks: 'week',
  months: 'month',
  years: 'year',
};

/** The interval node unit of a resolved time interval's unit. */
export function intervalNodeUnit(unit: TimeInterval['unit']): QueryIntervalUnit {
  return INTERVAL_NODE_UNIT[unit];
}

/** Converts a resolved time interval to a SQL interval literal. */
export function queryInterval(interval: TimeInterval): QueryIntervalLiteralNode {
  return q.uncached.interval(interval.value, INTERVAL_NODE_UNIT[interval.unit]);
}
