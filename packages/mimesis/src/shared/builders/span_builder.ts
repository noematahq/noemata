import type { Attributes } from '../otlp/attributes.ts';
import { generateSpanId, generateTraceId } from '../otlp/ids.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { OtelInstrumentationScope } from '../otlp/scope.ts';
import type { OtelSpan, SpanEvent, SpanKind, SpanLink, SpanStatus } from '../otlp/span.ts';
import { type DurationInput, type TimeInput, toDurationNano, toUnixNano } from '../otlp/time.ts';
import type { Rand } from '../rand/rand.ts';
import type { Envelope } from '../writer/envelope.ts';

export interface SpanBuilderInit {
  name: string;
  kind?: SpanKind;
}

export class SpanBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private readonly _rand: Rand;
  private readonly _spanId: string;
  private _name: string;
  private _kind: SpanKind;
  private _startNano: bigint | undefined;
  private _durationNano: bigint;
  private _attributes: Attributes;
  private _events: SpanEvent[];
  private _links: SpanLink[];
  private _status: SpanStatus;
  private readonly _children: SpanBuilder[];

  constructor(
    resource: OtelResource,
    scope: OtelInstrumentationScope,
    rand: Rand,
    init: SpanBuilderInit,
  ) {
    this._resource = resource;
    this._scope = scope;
    this._rand = rand;
    this._spanId = generateSpanId(rand);
    this._name = init.name;
    this._kind = init.kind ?? 'internal';
    this._startNano = undefined;
    this._durationNano = 0n;
    this._attributes = {};
    this._events = [];
    this._links = [];
    this._status = { code: 'unset' };
    this._children = [];
  }

  spanId(): string {
    return this._spanId;
  }

  start(time: TimeInput): this {
    this._startNano = toUnixNano(time);
    return this;
  }

  duration(duration: DurationInput): this {
    const nano = toDurationNano(duration);
    // ClickHouse's `Duration` column is UInt64; the encoder would throw
    // on a negative value and abort the entire batch flush. Reject at
    // the source so the bad input surfaces at the call site.
    if (nano < 0n) {
      throw new Error(`Span "${this._name}" duration must be non-negative, got ${nano}ns`);
    }
    this._durationNano = nano;
    return this;
  }

  attributes(attributes: Attributes): this {
    this._attributes = { ...this._attributes, ...attributes };
    return this;
  }

  ok(): this {
    this._status = { code: 'ok' };
    return this;
  }

  error(message?: string): this {
    this._status = { code: 'error', message };
    return this;
  }

  event(event: SpanEvent): this {
    this._events.push(event);
    return this;
  }

  link(link: SpanLink): this {
    this._links.push(link);
    return this;
  }

  children(...children: SpanBuilder[]): this {
    this._children.push(...children);
    return this;
  }

  /**
   * Walk the span tree and emit one envelope per span. The root assigns a
   * fresh trace ID (drawn from the RNG); descendants inherit it.
   */
  serialize(traceId?: string, parentSpanId?: string): Envelope[] {
    if (this._startNano === undefined) {
      throw new Error(
        `Span "${this._name}" missing start time; call .start(...) before serializing`,
      );
    }
    const tid = traceId ?? generateTraceId(this._rand);
    const span: OtelSpan = {
      traceId: tid,
      spanId: this._spanId,
      parentSpanId,
      name: this._name,
      kind: this._kind,
      startTimeUnixNano: this._startNano,
      endTimeUnixNano: this._startNano + this._durationNano,
      attributes: this._attributes,
      events: this._events,
      links: this._links,
      status: this._status,
    };
    const envelopes: Envelope[] = [
      { trace: { resource: this._resource, scope: this._scope, span } },
    ];
    for (const child of this._children) {
      envelopes.push(...child.serialize(tid, this._spanId));
    }
    return envelopes;
  }
}
