import type { Attributes } from '../otlp/attributes.ts';
import { type ExemplarInit, toExemplarValue } from '../otlp/exemplar.ts';
import type { AggregationTemporality, ExemplarValue, OtelSumMetric } from '../otlp/metric.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { OtelInstrumentationScope } from '../otlp/scope.ts';
import { type TimeInput, toUnixNano } from '../otlp/time.ts';
import type { Envelope } from '../writer/envelope.ts';

export interface SumBuilderInit {
  name: string;
  description?: string;
  unit?: string;
  isMonotonic?: boolean;
  aggregationTemporality?: AggregationTemporality;
}

export class SumBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _metric: OtelSumMetric;

  constructor(resource: OtelResource, scope: OtelInstrumentationScope, init: SumBuilderInit) {
    this._resource = resource;
    this._scope = scope;
    this._metric = {
      name: init.name,
      description: init.description,
      unit: init.unit,
      isMonotonic: init.isMonotonic ?? true,
      aggregationTemporality: init.aggregationTemporality ?? 'cumulative',
    };
  }

  metric(): OtelSumMetric {
    return this._metric;
  }

  point(time: TimeInput): SumPointBuilder {
    return new SumPointBuilder(this._resource, this._scope, this._metric, time);
  }
}

class SumPointBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _metric: OtelSumMetric;
  private _startNano: bigint;
  private _timeNano: bigint;
  private _value: number;
  private _attributes: Attributes;
  private _flags: number | undefined;
  private _exemplars: ExemplarValue[] | undefined;

  constructor(
    resource: OtelResource,
    scope: OtelInstrumentationScope,
    metric: OtelSumMetric,
    time: TimeInput,
  ) {
    this._resource = resource;
    this._scope = scope;
    this._metric = metric;
    this._timeNano = toUnixNano(time);
    this._startNano = this._timeNano;
    this._value = 0;
    this._attributes = {};
  }

  /** Start time. Default equals point time (for cumulative observations). */
  start(time: TimeInput): this {
    this._startNano = toUnixNano(time);
    return this;
  }

  value(value: number): this {
    this._value = value;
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

  /** Attach an exemplar tying this point to a trace+span (or a raw sample). */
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
        sum: {
          resource: this._resource,
          scope: this._scope,
          metric: this._metric,
          point: {
            attributes: this._attributes,
            startTimeUnixNano: this._startNano,
            timeUnixNano: this._timeNano,
            value: this._value,
            flags: this._flags,
            exemplars: this._exemplars,
          },
        },
      },
    ];
  }
}
