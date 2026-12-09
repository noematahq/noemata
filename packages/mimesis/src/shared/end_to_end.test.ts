import { ATTR_HTTP_REQUEST_METHOD, ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { describe, expect, it } from 'vitest';
import { mimesis } from './mimesis.ts';
import { timerange } from './schedule/timerange.ts';
import { collect } from './stream/collect.ts';
import { merge } from './stream/merge.ts';
import { type Envelope, isTrace } from './writer/envelope.ts';
import { InMemoryWriter } from './writer/in_memory_writer.ts';

const T0 = 1_700_000_000_000;

function summary(envelopes: readonly Envelope[]) {
  return envelopes.filter(isTrace).map(({ trace }) => ({
    serviceName: trace.resource.attributes[ATTR_SERVICE_NAME],
    spanName: trace.span.name,
    spanKind: trace.span.kind,
    startMs: Number(trace.span.startTimeUnixNano / 1_000_000n),
    durationMs: Number((trace.span.endTimeUnixNano - trace.span.startTimeUnixNano) / 1_000_000n),
    statusCode: trace.span.status.code,
  }));
}

describe('end-to-end', () => {
  it('timerange + rate + span builder + InMemoryWriter snapshots cleanly', async () => {
    const m = mimesis({ seed: 0 });
    const flask = m
      .resource({ [ATTR_SERVICE_NAME]: 'orders' })
      .scope({ name: 'opentelemetry.instrumentation.flask' });

    const events = timerange(T0, T0 + 60_000)
      .interval('30s')
      .rate(2)
      .generator((ts) =>
        flask
          .span({ name: 'GET /orders', kind: 'server' })
          .start(ts)
          .duration(50)
          .attributes({ [ATTR_HTTP_REQUEST_METHOD]: 'GET' })
          .ok()
          .serialize(),
      );

    const writer = new InMemoryWriter();
    await writer.write(events, { signal: null });

    expect(summary(writer.envelopes)).toMatchInlineSnapshot(`
      [
        {
          "durationMs": 50,
          "serviceName": "orders",
          "spanKind": "server",
          "spanName": "GET /orders",
          "startMs": 1700000000000,
          "statusCode": "ok",
        },
        {
          "durationMs": 50,
          "serviceName": "orders",
          "spanKind": "server",
          "spanName": "GET /orders",
          "startMs": 1700000000000,
          "statusCode": "ok",
        },
        {
          "durationMs": 50,
          "serviceName": "orders",
          "spanKind": "server",
          "spanName": "GET /orders",
          "startMs": 1700000030000,
          "statusCode": "ok",
        },
        {
          "durationMs": 50,
          "serviceName": "orders",
          "spanKind": "server",
          "spanName": "GET /orders",
          "startMs": 1700000030000,
          "statusCode": "ok",
        },
      ]
    `);
  });

  it('merges two service streams into one writer call', async () => {
    const m = mimesis({ seed: 7 });
    const orders = m.resource({ [ATTR_SERVICE_NAME]: 'orders' }).scope({ name: 'flask' });
    const cart = m.resource({ [ATTR_SERVICE_NAME]: 'cart' }).scope({ name: 'flask' });

    const ordersStream = timerange(T0, T0 + 30_000)
      .interval('30s')
      .generator((ts) =>
        orders
          .span({ name: 'orders.handle', kind: 'server' })
          .start(ts)
          .duration(10)
          .ok()
          .serialize(),
      );
    const cartStream = timerange(T0, T0 + 30_000)
      .interval('30s')
      .generator((ts) =>
        cart.span({ name: 'cart.handle', kind: 'server' }).start(ts).duration(10).ok().serialize(),
      );

    const writer = new InMemoryWriter();
    await writer.write(merge(ordersStream, cartStream), { signal: null });

    expect(writer.envelopes).toHaveLength(2);
    const names = writer.envelopes
      .filter(isTrace)
      .map((e) => e.trace.resource.attributes[ATTR_SERVICE_NAME])
      .sort();
    expect(names).toEqual(['cart', 'orders']);
  });

  it('respects an aborted signal mid-stream', async () => {
    const m = mimesis({ seed: 0 });
    const scope = m.resource({ [ATTR_SERVICE_NAME]: 'orders' }).scope({ name: 's' });
    const stream = timerange(T0, T0 + 10 * 30_000)
      .interval('30s')
      .generator((ts) =>
        scope.span({ name: 'op', kind: 'internal' }).start(ts).duration(1).serialize(),
      );

    const ac = new AbortController();
    ac.abort();
    const writer = new InMemoryWriter();
    await writer.write(stream, { signal: ac.signal });
    expect(writer.envelopes).toHaveLength(0);
  });

  it('collects an unflattened generator output the same as a flattened one', async () => {
    const m = mimesis({ seed: 0 });
    const scope = m.resource({ [ATTR_SERVICE_NAME]: 'orders' }).scope({ name: 's' });
    const flat = timerange(T0, T0 + 30_000)
      .interval('30s')
      .generator((ts) =>
        scope
          .span({ name: 'parent', kind: 'server' })
          .start(ts)
          .duration(20)
          .children(
            scope
              .span({ name: 'child', kind: 'internal' })
              .start(ts + 5)
              .duration(10)
              .ok(),
          )
          .ok()
          .serialize(),
      );
    const items = await collect(flat);
    expect(items).toHaveLength(2);
    const [first, second] = items;
    if (!isTrace(first) || !isTrace(second)) {
      throw new Error('expected trace envelopes');
    }
    expect(first.trace.span.name).toBe('parent');
    expect(second.trace.span.name).toBe('child');
    expect(second.trace.span.parentSpanId).toBe(first.trace.span.spanId);
  });
});
