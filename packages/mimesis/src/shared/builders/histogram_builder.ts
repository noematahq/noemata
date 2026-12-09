import type { Attributes } from '../otlp/attributes.ts';
import { type ExemplarInit, toExemplarValue } from '../otlp/exemplar.ts';
import type { AggregationTemporality, ExemplarValue, OtelHistogramMetric } from '../otlp/metric.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { OtelInstrumentationScope } from '../otlp/scope.ts';
import { type TimeInput, toUnixNano } from '../otlp/time.ts';
import type { Envelope } from '../writer/envelope.ts';

export interface HistogramBuilderInit {
  name: string;
  description?: string;
  unit?: string;
  /**
   * Explicit bucket boundaries (sorted ascending). The histogram has
   * `bounds.length + 1` buckets: `(-inf, b0]`, `(b0, b1]`, ..., `(bn, +inf)`.
   */
  bounds: readonly number[];
  aggregationTemporality?: AggregationTemporality;
}

export class HistogramBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _metric: OtelHistogramMetric;
  private readonly _bounds: readonly number[];

  constructor(resource: OtelResource, scope: OtelInstrumentationScope, init: HistogramBuilderInit) {
    if (!isStrictlyAscending(init.bounds)) {
      throw new Error(
        `Histogram bounds must be strictly ascending: got [${init.bounds.join(', ')}]`,
      );
    }
    this._resource = resource;
    this._scope = scope;
    this._metric = {
      name: init.name,
      description: init.description,
      unit: init.unit,
      aggregationTemporality: init.aggregationTemporality ?? 'cumulative',
    };
    this._bounds = init.bounds;
  }

  metric(): OtelHistogramMetric {
    return this._metric;
  }

  bounds(): readonly number[] {
    return this._bounds;
  }

  point(time: TimeInput): HistogramPointBuilder {
    return new HistogramPointBuilder(this._resource, this._scope, this._metric, this._bounds, time);
  }
}

class HistogramPointBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _metric: OtelHistogramMetric;
  private readonly _bounds: readonly number[];
  private _startNano: bigint;
  private _timeNano: bigint;
  private _count: bigint;
  private _sum: number | undefined;
  private _bucketCounts: bigint[];
  private _min: number | undefined;
  private _max: number | undefined;
  private _attributes: Attributes;
  private _flags: number | undefined;
  private _exemplars: ExemplarValue[] | undefined;

  constructor(
    resource: OtelResource,
    scope: OtelInstrumentationScope,
    metric: OtelHistogramMetric,
    bounds: readonly number[],
    time: TimeInput,
  ) {
    this._resource = resource;
    this._scope = scope;
    this._metric = metric;
    this._bounds = bounds;
    this._timeNano = toUnixNano(time);
    this._startNano = this._timeNano;
    this._count = 0n;
    this._bucketCounts = new Array(bounds.length + 1).fill(0n);
    this._attributes = {};
  }

  start(time: TimeInput): this {
    this._startNano = toUnixNano(time);
    return this;
  }

  /**
   * Add an observation. Increments the appropriate bucket and updates
   * count, sum, min, max. Bucket semantics: `(prev, bound]` — a value
   * equal to a boundary lands in the lower bucket.
   */
  observe(value: number): this {
    let i = 0;
    while (i < this._bounds.length && value > this._bounds[i]) {
      i++;
    }
    this._bucketCounts[i]++;
    this._count++;
    this._sum = (this._sum ?? 0) + value;
    if (this._min === undefined || value < this._min) {
      this._min = value;
    }
    if (this._max === undefined || value > this._max) {
      this._max = value;
    }
    return this;
  }

  observations(values: readonly number[]): this {
    for (const value of values) {
      this.observe(value);
    }
    return this;
  }

  /** Set count explicitly (overrides accumulated observations). */
  count(count: bigint): this {
    this._count = count;
    return this;
  }

  sum(sum: number): this {
    this._sum = sum;
    return this;
  }

  bucketCounts(counts: readonly bigint[]): this {
    if (counts.length !== this._bounds.length + 1) {
      throw new Error(
        `bucketCounts length ${counts.length} does not match bounds.length + 1 (${this._bounds.length + 1})`,
      );
    }
    this._bucketCounts = [...counts];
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
        histogram: {
          resource: this._resource,
          scope: this._scope,
          metric: this._metric,
          point: {
            attributes: this._attributes,
            startTimeUnixNano: this._startNano,
            timeUnixNano: this._timeNano,
            count: this._count,
            sum: this._sum,
            bucketCounts: this._bucketCounts,
            explicitBounds: [...this._bounds],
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

function isStrictlyAscending(values: readonly number[]): boolean {
  for (let i = 1; i < values.length; i++) {
    if (values[i] <= values[i - 1]) {
      return false;
    }
  }
  return true;
}
