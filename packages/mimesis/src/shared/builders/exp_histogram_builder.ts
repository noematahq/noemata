import type { Attributes } from '../otlp/attributes.ts';
import { type ExemplarInit, toExemplarValue } from '../otlp/exemplar.ts';
import type {
  AggregationTemporality,
  ExemplarValue,
  OtelExpHistogramMetric,
} from '../otlp/metric.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { OtelInstrumentationScope } from '../otlp/scope.ts';
import { type TimeInput, toUnixNano } from '../otlp/time.ts';
import type { Envelope } from '../writer/envelope.ts';

export interface ExpHistogramBuilderInit {
  name: string;
  description?: string;
  unit?: string;
  aggregationTemporality?: AggregationTemporality;
}

export class ExpHistogramBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _metric: OtelExpHistogramMetric;

  constructor(
    resource: OtelResource,
    scope: OtelInstrumentationScope,
    init: ExpHistogramBuilderInit,
  ) {
    this._resource = resource;
    this._scope = scope;
    this._metric = {
      name: init.name,
      description: init.description,
      unit: init.unit,
      aggregationTemporality: init.aggregationTemporality ?? 'cumulative',
    };
  }

  metric(): OtelExpHistogramMetric {
    return this._metric;
  }

  point(time: TimeInput): ExpHistogramPointBuilder {
    return new ExpHistogramPointBuilder(this._resource, this._scope, this._metric, time);
  }
}

class ExpHistogramPointBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _metric: OtelExpHistogramMetric;
  private _startNano: bigint;
  private _timeNano: bigint;
  private _count: bigint;
  private _sum: number | undefined;
  private _scale: number;
  private _zeroCount: bigint;
  private _positiveOffset: number;
  private _positiveBucketCounts: bigint[];
  private _negativeOffset: number;
  private _negativeBucketCounts: bigint[];
  private _min: number | undefined;
  private _max: number | undefined;
  private _attributes: Attributes;
  private _flags: number | undefined;
  private _exemplars: ExemplarValue[] | undefined;

  constructor(
    resource: OtelResource,
    scope: OtelInstrumentationScope,
    metric: OtelExpHistogramMetric,
    time: TimeInput,
  ) {
    this._resource = resource;
    this._scope = scope;
    this._metric = metric;
    this._timeNano = toUnixNano(time);
    this._startNano = this._timeNano;
    this._count = 0n;
    this._scale = 0;
    this._zeroCount = 0n;
    this._positiveOffset = 0;
    this._positiveBucketCounts = [];
    this._negativeOffset = 0;
    this._negativeBucketCounts = [];
    this._attributes = {};
  }

  start(time: TimeInput): this {
    this._startNano = toUnixNano(time);
    return this;
  }

  count(count: bigint): this {
    this._count = count;
    return this;
  }

  sum(sum: number): this {
    this._sum = sum;
    return this;
  }

  scale(scale: number): this {
    this._scale = scale;
    return this;
  }

  zeroCount(count: bigint): this {
    this._zeroCount = count;
    return this;
  }

  /** Positive side: starting bucket index + bucket counts. */
  positive(offset: number, counts: readonly bigint[]): this {
    this._positiveOffset = offset;
    this._positiveBucketCounts = [...counts];
    return this;
  }

  /** Negative side: starting bucket index + bucket counts. */
  negative(offset: number, counts: readonly bigint[]): this {
    this._negativeOffset = offset;
    this._negativeBucketCounts = [...counts];
    return this;
  }

  min(min: number): this {
    this._min = min;
    return this;
  }

  max(max: number): this {
    this._max = max;
    return this;
  }

  attributes(attributes: Attributes): this {
    this._attributes = { ...this._attributes, ...attributes };
    return this;
  }

  flags(flags: number): this {
    this._flags = flags;
    return this;
  }

  exemplar(init: ExemplarInit): this {
    if (this._exemplars === undefined) {
      this._exemplars = [];
    }
    this._exemplars.push(toExemplarValue(init, this._timeNano));
    return this;
  }

  serialize(): Envelope[] {
    return [
      {
        expHistogram: {
          resource: this._resource,
          scope: this._scope,
          metric: this._metric,
          point: {
            attributes: this._attributes,
            startTimeUnixNano: this._startNano,
            timeUnixNano: this._timeNano,
            count: this._count,
            sum: this._sum,
            scale: this._scale,
            zeroCount: this._zeroCount,
            positiveOffset: this._positiveOffset,
            positiveBucketCounts: this._positiveBucketCounts,
            negativeOffset: this._negativeOffset,
            negativeBucketCounts: this._negativeBucketCounts,
            min: this._min,
            max: this._max,
            flags: this._flags,
            exemplars: this._exemplars,
          },
        },
      },
    ];
  }
}
