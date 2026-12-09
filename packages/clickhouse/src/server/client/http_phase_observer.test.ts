import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { context, trace } from '@opentelemetry/api';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TelemetryCapture, registerTelemetryCapture, withActiveSpan } from '@noemata/telemetry';
import { initServerTelemetry } from '@noemata/telemetry/server';
import {
  ATTR_NOEMATA_HTTP_CONNECT,
  ATTR_NOEMATA_HTTP_DNS,
  ATTR_NOEMATA_HTTP_SOCKET_REUSED,
  ATTR_NOEMATA_HTTP_SOCKET_WAIT,
  ATTR_NOEMATA_HTTP_TRANSPORT,
} from '@noemata/telemetry/semconv';
import { observeClickHouseHTTPPhases } from './http_phase_observer.ts';

/**
 * A stand-in ClickHouse: the observer reads phases off Node's own HTTP client, so
 * the only thing the far end has to do is answer.
 */
let server: http.Server;
let origin: string;
/** The same server by name, so a request against it performs a real DNS lookup. */
let namedOrigin: string;
let capture: TelemetryCapture;
let detach: () => void;

beforeAll(async () => {
  server = http.createServer((_req, res) => res.end('ok'));
  // Bound on every interface so both the literal and the name reach it.
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;
  namedOrigin = `http://localhost:${port}`;

  trace.disable();
  context.disable();
  await initServerTelemetry({});
  capture = new TelemetryCapture();
  detach = registerTelemetryCapture(capture);
});

afterAll(async () => {
  detach?.();
  trace.disable();
  context.disable();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => capture.clear());

/** Teardowns to run whatever the test asserted, so a failure can't leak a subscription. */
const teardowns: Array<() => void> = [];
afterEach(() => {
  while (teardowns.length > 0) {
    teardowns.pop()?.();
  }
});

function observe(target: string): void {
  teardowns.push(observeClickHouseHTTPPhases(target));
}

/** Issue one request under a span and return that span's recorded attributes. */
async function requestUnderSpan(agent?: http.Agent, target = origin) {
  await withActiveSpan('probe', {}, async () => {
    await new Promise<void>((resolve, reject) => {
      const request = http.request(`${target}/`, { method: 'POST', agent }, (response) => {
        response.resume();
        response.once('end', resolve);
      });
      request.once('error', reject);
      request.end('SELECT 1');
    });
    // The socket phases are stamped from listeners that fire during the request;
    // the span is still open here, which is the point.
  });
  const span = capture.getSpans().find((s) => s.name === 'probe');
  if (!span) {
    throw new Error('probe span was not captured');
  }
  return span.attributes;
}

describe('observeClickHouseHTTPPhases', () => {
  it('stamps the socket wait and connect time of a fresh socket', async () => {
    observe(origin);
    const attributes = await requestUnderSpan();

    expect(attributes[ATTR_NOEMATA_HTTP_SOCKET_REUSED]).toBe(false);
    for (const attribute of [ATTR_NOEMATA_HTTP_SOCKET_WAIT, ATTR_NOEMATA_HTTP_CONNECT]) {
      expect(typeof attributes[attribute], attribute).toBe('number');
      expect(attributes[attribute] as number).toBeGreaterThanOrEqual(0);
    }
    // No DNS phase for an address literal: Node resolves nothing, so `lookup`
    // never fires. An absent phase means "did not run", not "not measured".
    expect(attributes[ATTR_NOEMATA_HTTP_DNS]).toBeUndefined();
  });

  it('stamps the DNS phase when the host has to be resolved', async () => {
    observe(namedOrigin);
    const attributes = await requestUnderSpan(undefined, namedOrigin);

    expect(typeof attributes[ATTR_NOEMATA_HTTP_DNS]).toBe('number');
    // Phases are cumulative from socket assignment, so connect cannot precede DNS.
    expect(attributes[ATTR_NOEMATA_HTTP_CONNECT] as number).toBeGreaterThanOrEqual(
      attributes[ATTR_NOEMATA_HTTP_DNS] as number,
    );
  });

  it('reports a pooled socket as reused, with no connect phases', async () => {
    observe(origin);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      await requestUnderSpan(agent);
      capture.clear();
      const attributes = await requestUnderSpan(agent);

      expect(attributes[ATTR_NOEMATA_HTTP_SOCKET_REUSED]).toBe(true);
      expect(typeof attributes[ATTR_NOEMATA_HTTP_SOCKET_WAIT]).toBe('number');
      // Absent by definition: a connected socket runs no lookup or connect.
      expect(attributes[ATTR_NOEMATA_HTTP_DNS]).toBeUndefined();
      expect(attributes[ATTR_NOEMATA_HTTP_CONNECT]).toBeUndefined();
    } finally {
      agent.destroy();
    }
  });

  it('leaves requests to other authorities alone', async () => {
    // Observing a different port must not instrument this one — the filter is
    // what keeps the OTLP exporter's own requests out of the data.
    observe('http://127.0.0.1:1');
    const attributes = await requestUnderSpan();

    expect(attributes[ATTR_NOEMATA_HTTP_SOCKET_WAIT]).toBeUndefined();
    expect(attributes[ATTR_NOEMATA_HTTP_SOCKET_REUSED]).toBeUndefined();
  });

  it('stops stamping once the last observer tears down', async () => {
    const stop = observeClickHouseHTTPPhases(origin);
    stop();
    // A second release must not disturb anything either.
    stop();

    const attributes = await requestUnderSpan();
    expect(attributes[ATTR_NOEMATA_HTTP_SOCKET_WAIT]).toBeUndefined();
  });

  it('keeps observing while another observer of the same host is still open', async () => {
    observe(origin);
    const second = observeClickHouseHTTPPhases(origin);
    second();

    const attributes = await requestUnderSpan();
    expect(typeof attributes[ATTR_NOEMATA_HTTP_SOCKET_WAIT]).toBe('number');
  });
});

describe('observeClickHouseHTTPPhases — undici (global fetch)', () => {
  /** Issue one `fetch` under a span and return that span's recorded attributes. */
  async function fetchUnderSpan(target = origin) {
    await withActiveSpan('proxy-probe', {}, async () => {
      const response = await fetch(`${target}/`, { method: 'POST', body: 'SELECT 1' });
      await response.text();
    });
    const span = capture.getSpans().find((s) => s.name === 'proxy-probe');
    if (!span) {
      throw new Error('proxy-probe span was not captured');
    }
    return span.attributes;
  }

  it('stamps the connection wait on a relayed fetch, tagged as the undici transport', async () => {
    observe(origin);
    const attributes = await fetchUnderSpan();

    expect(attributes[ATTR_NOEMATA_HTTP_TRANSPORT]).toBe('undici');
    expect(typeof attributes[ATTR_NOEMATA_HTTP_SOCKET_WAIT]).toBe('number');
    expect(attributes[ATTR_NOEMATA_HTTP_SOCKET_WAIT] as number).toBeGreaterThanOrEqual(0);
    expect(typeof attributes[ATTR_NOEMATA_HTTP_SOCKET_REUSED]).toBe('boolean');
    // undici publishes its connect events at pool level with no request
    // identity, so the phases are deliberately not split on this transport.
    expect(attributes[ATTR_NOEMATA_HTTP_DNS]).toBeUndefined();
    expect(attributes[ATTR_NOEMATA_HTTP_CONNECT]).toBeUndefined();
  });

  it('tells a connection established for the request from one found in the pool', async () => {
    // Both outcomes must appear or the flag proves nothing. Not asserted
    // per-request: undici releases a client back to its pool asynchronously, so
    // even sequential fetches establish a second connection before settling into
    // reuse — which is the churn this flag exists to expose. The by-name origin
    // is fetched by no other test, so its pool starts empty whatever the order.
    observe(namedOrigin);
    const reused: unknown[] = [];
    for (let i = 0; i < 4; i += 1) {
      capture.clear();
      reused.push((await fetchUnderSpan(namedOrigin))[ATTR_NOEMATA_HTTP_SOCKET_REUSED]);
    }

    expect(reused).toContain(false);
    expect(reused).toContain(true);
  });

  it('leaves fetches to other origins alone', async () => {
    observe('http://127.0.0.1:1');
    const attributes = await fetchUnderSpan();

    expect(attributes[ATTR_NOEMATA_HTTP_SOCKET_WAIT]).toBeUndefined();
    expect(attributes[ATTR_NOEMATA_HTTP_TRANSPORT]).toBeUndefined();
  });

  it('stops stamping once the observer tears down', async () => {
    observeClickHouseHTTPPhases(origin)();
    const attributes = await fetchUnderSpan();
    expect(attributes[ATTR_NOEMATA_HTTP_SOCKET_WAIT]).toBeUndefined();
  });
});
