import type { Attributes } from './attributes.ts';

export type AggregationTemporality = 'unspecified' | 'delta' | 'cumulative';

export interface ExemplarValue {
  filteredAttributes: Attributes;
  timeUnixNano: bigint;
  value: number;
  spanId?: string;
  traceId?: string;
}

export interface OtelSumMetric {
  name: string;
  description?: string;
  unit?: string;
  isMonotonic: boolean;
  aggregationTemporality: AggregationTemporality;
}

export interface OtelSumDataPoint {
  attributes: Attributes;
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
  value: number;
  flags?: number;
  exemplars?: ExemplarValue[];
}

export interface OtelGaugeMetric {
  name: string;
  description?: string;
  unit?: string;
}

export interface OtelGaugeDataPoint {
  attributes: Attributes;
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
  value: number;
  flags?: number;
  exemplars?: ExemplarValue[];
}

export interface OtelHistogramMetric {
  name: string;
  description?: string;
  unit?: string;
  aggregationTemporality: AggregationTemporality;
}

export interface OtelHistogramDataPoint {
  attributes: Attributes;
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
  count: bigint;
  sum?: number;
  bucketCounts: bigint[];
  explicitBounds: number[];
  min?: number;
  max?: number;
  flags?: number;
  exemplars?: ExemplarValue[];
}

export interface OtelExpHistogramMetric {
  name: string;
  description?: string;
  unit?: string;
  aggregationTemporality: AggregationTemporality;
}

export interface OtelExpHistogramDataPoint {
  attributes: Attributes;
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
  count: bigint;
  sum?: number;
  scale: number;
  zeroCount: bigint;
  positiveOffset: number;
  positiveBucketCounts: bigint[];
  negativeOffset: number;
  negativeBucketCounts: bigint[];
  min?: number;
  max?: number;
  flags?: number;
  exemplars?: ExemplarValue[];
}

export interface OtelSummaryMetric {
  name: string;
  description?: string;
  unit?: string;
}

export interface QuantileValue {
  quantile: number;
  value: number;
}

export interface OtelSummaryDataPoint {
  attributes: Attributes;
  startTimeUnixNano: bigint;
  timeUnixNano: bigint;
  count: bigint;
  sum: number;
  quantileValues: QuantileValue[];
  flags?: number;
}
