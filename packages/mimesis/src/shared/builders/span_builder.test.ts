import {
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_ROUTE,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_NAMESPACE,
} from '@opentelemetry/semantic-conventions';
import { describe, expect, it } from 'vitest';
import { mimesis } from '../index.ts';
import { type Envelope, isTrace } from '../writer/envelope.ts';

const T0_MS = 1_700_000_000_000;

function structural(envelopes: readonly Envelope[]) {
  return envelopes.filter(isTrace).map(({ trace }) => ({
    serviceName: trace.resource.attributes[ATTR_SERVICE_NAME],
    scopeName: trace.scope.name,
    spanName: trace.span.name,
    spanKind: trace.span.kind,
    traceId: trace.span.traceId,
    spanId: trace.span.spanId,
    parentSpanId: trace.span.parentSpanId,
    startTimeUnixNano: trace.span.startTimeUnixNano.toString(),
    endTimeUnixNano: trace.span.endTimeUnixNano.toString(),
    attributes: trace.span.attributes,
    statusCode: trace.span.status.code,
  }));
}

function buildTree(seed: number | string) {
  const m = mimesis({ seed });
  const orders = m.resource({
    [ATTR_SERVICE_NAME]: 'orders',
    [ATTR_SERVICE_NAMESPACE]: 'shop',
  });
  const flask = orders.scope({
    name: 'opentelemetry.instrumentation.flask',
    version: '0.45b0',
  });
  return flask
    .span({ name: 'GET /orders/:id', kind: 'server' })
    .start(T0_MS)
    .duration(120)
    .attributes({
      [ATTR_HTTP_REQUEST_METHOD]: 'GET',
      [ATTR_HTTP_ROUTE]: '/orders/:id',
    })
    .ok()
    .children(
      flask
        .span({ name: 'SELECT orders', kind: 'client' })
        .start(T0_MS + 10)
        .duration(80)
        .attributes({ 'db.system': 'postgresql' })
        .ok(),
    )
    .serialize();
}

describe('SpanBuilder', () => {
  it('emits parent-then-child envelopes carrying resource and scope', () => {
    const envelopes = buildTree(0);
    expect(envelopes).toHaveLength(2);
    const [parent, child] = envelopes;
    if (!isTrace(parent) || !isTrace(child)) {
      throw new Error('expected trace envelopes');
    }
    expect(parent.trace.span.parentSpanId).toBeUndefined();
    expect(child.trace.span.parentSpanId).toBe(parent.trace.span.spanId);
    expect(parent.trace.span.traceId).toBe(child.trace.span.traceId);
    expect(parent.trace.resource).toBe(child.trace.resource);
    expect(parent.trace.scope).toBe(child.trace.scope);
  });

  it('is deterministic across runs with the same seed', () => {
    expect(structural(buildTree(42))).toEqual(structural(buildTree(42)));
  });

  it('produces different IDs for different seeds', () => {
    const a = structural(buildTree('seed-a'));
    const b = structural(buildTree('seed-b'));
    expect(a[0].traceId).not.toBe(b[0].traceId);
    expect(a[0].spanId).not.toBe(b[0].spanId);
  });

  it('locks the canonical envelope shape for a seeded scenario', () => {
    expect(structural(buildTree(42))).toMatchInlineSnapshot(`
      [
        {
          "attributes": {
            "http.request.method": "GET",
            "http.route": "/orders/:id",
          },
          "endTimeUnixNano": "1700000000120000000",
          "parentSpanId": undefined,
          "scopeName": "opentelemetry.instrumentation.flask",
          "serviceName": "orders",
          "spanId": "99e1ef7c72c32b8a",
          "spanKind": "server",
          "spanName": "GET /orders/:id",
          "startTimeUnixNano": "1700000000000000000",
          "statusCode": "ok",
          "traceId": "2cc09a8a86cec4d345f245149fef4401",
        },
        {
          "attributes": {
            "db.system": "postgresql",
          },
          "endTimeUnixNano": "1700000000090000000",
          "parentSpanId": "99e1ef7c72c32b8a",
          "scopeName": "opentelemetry.instrumentation.flask",
          "serviceName": "orders",
          "spanId": "da3b32c0ab73b0ad",
          "spanKind": "client",
          "spanName": "SELECT orders",
          "startTimeUnixNano": "1700000000010000000",
          "statusCode": "ok",
          "traceId": "2cc09a8a86cec4d345f245149fef4401",
        },
      ]
    `);
  });

  it('throws when serialized before start time is set', () => {
    const span = mimesis({ seed: 0 })
      .resource({ [ATTR_SERVICE_NAME]: 'orders' })
      .scope({ name: 'noop' })
      .span({ name: 'no-start' });
    expect(() => span.serialize()).toThrow(/missing start time/);
  });

  it('rejects negative durations at the builder rather than aborting the batch later', () => {
    const span = mimesis({ seed: 0 })
      .resource({ [ATTR_SERVICE_NAME]: 'orders' })
      .scope({ name: 'noop' })
      .span({ name: 'reversed' })
      .start(T0_MS);
    expect(() => span.duration(-1)).toThrow(/duration must be non-negative/);
    expect(() => span.duration(-1n)).toThrow(/duration must be non-negative/);
  });
});
