import type { Attributes } from '../otlp/attributes.ts';
import type { OtelSummaryMetric, QuantileValue } from '../otlp/metric.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { OtelInstrumentationScope } from '../otlp/scope.ts';
import { type TimeInput, toUnixNano } from '../otlp/time.ts';
import type { Envelope } from '../writer/envelope.ts';

export interface SummaryBuilderInit {
  name: string;
  description?: string;
  unit?: string;
}

export class SummaryBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _metric: OtelSummaryMetric;

  constructor(resource: OtelResource, scope: OtelInstrumentationScope, init: SummaryBuilderInit) {
    this._resource = resource;
    this._scope = scope;
    this._metric = { name: init.name, description: init.description, unit: init.unit };
  }

  metric(): OtelSummaryMetric {
    return this._metric;
  }

  point(time: TimeInput): SummaryPointBuilder {
    return new SummaryPointBuilder(this._resource, this._scope, this._metric, time);
  }
}

class SummaryPointBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _metric: OtelSummaryMetric;
  private _startNano: bigint;
  private _timeNano: bigint;
  private _count: bigint;
  private _sum: number;
  private _quantileValues: QuantileValue[];
  private _attributes: Attributes;
  private _flags: number | undefined;

  constructor(
    resource: OtelResource,
    scope: OtelInstrumentationScope,
    metric: OtelSummaryMetric,
    time: TimeInput,
  ) {
    this._resource = resource;
    this._scope = scope;
    this._metric = metric;
    this._timeNano = toUnixNano(time);
    this._startNano = this._timeNano;
    this._count = 0n;
    this._sum = 0;
    this._quantileValues = [];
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

  /** Add one (quantile, value) sample. `quantile` is in [0, 1]. */
  quantile(quantile: number, value: number): this {
    if (quantile < 0 || quantile > 1) {
      throw new Error(`quantile must be in [0, 1], got ${quantile}`);
    }
    this._quantileValues.push({ quantile, value });
    return this;
  }

  /** Replace the full quantile/value set. */
  quantileValues(values: readonly QuantileValue[]): this {
    this._quantileValues = [...values];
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

  serialize(): Envelope[] {
    return [
      {
        summary: {
          resource: this._resource,
          scope: this._scope,
          metric: this._metric,
          point: {
            attributes: this._attributes,
            startTimeUnixNano: this._startNano,
            timeUnixNano: this._timeNano,
            count: this._count,
            sum: this._sum,
            quantileValues: this._quantileValues,
            flags: this._flags,
          },
        },
      },
    ];
  }
}
