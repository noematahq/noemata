import type { Attributes } from '../otlp/attributes.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { OtelInstrumentationScope } from '../otlp/scope.ts';
import type { Rand } from '../rand/rand.ts';
import { ExpHistogramBuilder, type ExpHistogramBuilderInit } from './exp_histogram_builder.ts';
import { GaugeBuilder, type GaugeBuilderInit } from './gauge_builder.ts';
import { HistogramBuilder, type HistogramBuilderInit } from './histogram_builder.ts';
import { LogBuilder } from './log_builder.ts';
import { SpanBuilder, type SpanBuilderInit } from './span_builder.ts';
import { SumBuilder, type SumBuilderInit } from './sum_builder.ts';
import { SummaryBuilder, type SummaryBuilderInit } from './summary_builder.ts';

export interface ScopeBuilderInit {
  name: string;
  version?: string;
  attributes?: Attributes;
  schemaUrl?: string;
}

export class ScopeBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _rand: Rand;

  constructor(resource: OtelResource, rand: Rand, init: ScopeBuilderInit) {
    this._resource = resource;
    this._rand = rand;
    this._scope = {
      name: init.name,
      version: init.version,
      attributes: init.attributes,
      schemaUrl: init.schemaUrl,
    };
  }

  scope(): OtelInstrumentationScope {
    return this._scope;
  }

  span(init: SpanBuilderInit): SpanBuilder {
    return new SpanBuilder(this._resource, this._scope, this._rand, init);
  }

  log(): LogBuilder {
    return new LogBuilder(this._resource, this._scope);
  }

  /** Monotonic Sum (a counter — values only ever go up). */
  counter(init: Omit<SumBuilderInit, 'isMonotonic'>): SumBuilder {
    return new SumBuilder(this._resource, this._scope, { ...init, isMonotonic: true });
  }

  /** Non-monotonic Sum (up-down counter — values can decrease). */
  upDownCounter(init: Omit<SumBuilderInit, 'isMonotonic'>): SumBuilder {
    return new SumBuilder(this._resource, this._scope, { ...init, isMonotonic: false });
  }

  /** Raw Sum (caller picks monotonicity / temporality explicitly). */
  sum(init: SumBuilderInit): SumBuilder {
    return new SumBuilder(this._resource, this._scope, init);
  }

  gauge(init: GaugeBuilderInit): GaugeBuilder {
    return new GaugeBuilder(this._resource, this._scope, init);
  }

  histogram(init: HistogramBuilderInit): HistogramBuilder {
    return new HistogramBuilder(this._resource, this._scope, init);
  }

  expHistogram(init: ExpHistogramBuilderInit): ExpHistogramBuilder {
    return new ExpHistogramBuilder(this._resource, this._scope, init);
  }

  summary(init: SummaryBuilderInit): SummaryBuilder {
    return new SummaryBuilder(this._resource, this._scope, init);
  }
}
