import type { AttributeValue, Attributes } from '../otlp/attributes.ts';
import { SEVERITY_NUMBER, type SeverityNumber } from '../otlp/log.ts';
import type { OtelResource } from '../otlp/resource.ts';
import type { OtelInstrumentationScope } from '../otlp/scope.ts';
import { type TimeInput, toUnixNano } from '../otlp/time.ts';
import type { Envelope } from '../writer/envelope.ts';

export class LogBuilder {
  private readonly _resource: OtelResource;
  private readonly _scope: OtelInstrumentationScope;
  private _timeNano: bigint | undefined;
  private _observedNano: bigint | undefined;
  private _severityNumber: number;
  private _severityText: string;
  private _body: AttributeValue | undefined;
  private _attributes: Attributes;
  private _traceId: string | undefined;
  private _spanId: string | undefined;
  private _flags: number | undefined;
  private _eventName: string | undefined;

  constructor(resource: OtelResource, scope: OtelInstrumentationScope) {
    this._resource = resource;
    this._scope = scope;
    this._severityNumber = SEVERITY_NUMBER.UNSPECIFIED;
    this._severityText = '';
    this._attributes = {};
  }

  timestamp(time: TimeInput): this {
    this._timeNano = toUnixNano(time);
    return this;
  }

  observedAt(time: TimeInput): this {
    this._observedNano = toUnixNano(time);
    return this;
  }

  severity(text: string, number?: SeverityNumber): this {
    this._severityText = text;
    if (number !== undefined) {
      this._severityNumber = number;
    } else {
      const upper = text.toUpperCase() as keyof typeof SEVERITY_NUMBER;
      this._severityNumber = SEVERITY_NUMBER[upper] ?? SEVERITY_NUMBER.UNSPECIFIED;
    }
    return this;
  }

  info(body?: AttributeValue): this {
    return this._levelShortcut('INFO', SEVERITY_NUMBER.INFO, body);
  }

  debug(body?: AttributeValue): this {
    return this._levelShortcut('DEBUG', SEVERITY_NUMBER.DEBUG, body);
  }

  warn(body?: AttributeValue): this {
    return this._levelShortcut('WARN', SEVERITY_NUMBER.WARN, body);
  }

  error(body?: AttributeValue): this {
    return this._levelShortcut('ERROR', SEVERITY_NUMBER.ERROR, body);
  }

  fatal(body?: AttributeValue): this {
    return this._levelShortcut('FATAL', SEVERITY_NUMBER.FATAL, body);
  }

  body(value: AttributeValue): this {
    this._body = value;
    return this;
  }

  attributes(attributes: Attributes): this {
    this._attributes = { ...this._attributes, ...attributes };
    return this;
  }

  /** Link this log record to a span by trace + span ID. */
  spanContext(traceId: string, spanId: string, flags?: number): this {
    this._traceId = traceId;
    this._spanId = spanId;
    if (flags !== undefined) {
      this._flags = flags;
    }
    return this;
  }

  eventName(name: string): this {
    this._eventName = name;
    return this;
  }

  serialize(): Envelope[] {
    if (this._timeNano === undefined) {
      throw new Error('LogRecord missing timestamp; call .timestamp(...) before serializing');
    }
    return [
      {
        log: {
          resource: this._resource,
          scope: this._scope,
          log: {
            timeUnixNano: this._timeNano,
            observedTimeUnixNano: this._observedNano,
            severityNumber: this._severityNumber,
            severityText: this._severityText,
            body: this._body,
            attributes: this._attributes,
            flags: this._flags,
            traceId: this._traceId,
            spanId: this._spanId,
            eventName: this._eventName,
          },
        },
      },
    ];
  }

  private _levelShortcut(text: string, number: number, body?: AttributeValue): this {
    this._severityText = text;
    this._severityNumber = number;
    if (body !== undefined) {
      this._body = body;
    }
    return this;
  }
}
