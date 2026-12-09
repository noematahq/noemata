import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { context, propagation, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TelemetryCapture,
  isTelemetryRecording,
  registerTelemetryCapture,
} from '../shared/index.ts';
import { initServerTelemetry } from './init_server_telemetry.ts';

afterEach(() => {
  trace.disable();
  logs.disable();
  context.disable();
  propagation.disable();
});

/**
 * Covers the collector-less path, which is what every CLI invocation takes:
 * recording is unconditional, export is what the collector config gates.
 */
describe('initServerTelemetry without a collector', () => {
  it('registers a tracer provider for telemetry capture', async () => {
    await initServerTelemetry({});
    const capture = new TelemetryCapture();
    const detach = registerTelemetryCapture(capture);

    trace.getTracer('test').startSpan('probe').end();
    detach();

    expect(capture.getSpans().map((span) => span.name)).toEqual(['probe']);
  });

  it('propagates trace context on outgoing requests', async () => {
    // Without one, `injectTraceContext` silently writes nothing and ClickHouse
    // can't correlate its server-side query spans back to the run.
    await initServerTelemetry({});
    const headers: Record<string, string> = {};

    trace.getTracer('test').startActiveSpan('probe', (span) => {
      propagation.inject(context.active(), headers);
      span.end();
    });

    expect(headers.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
  });

  it('reports that telemetry is recording', async () => {
    await initServerTelemetry({});
    expect(isTelemetryRecording()).toBe(true);
  });
});

describe('initServerTelemetry with a collector that rejects the export', () => {
  // Stands in for the reported case — a worktree whose collector isn't running,
  // where the flush fails with ECONNREFUSED. A collector that answers 400 fails
  // the same export without the retry backoff a dead port would spend.
  let collector: Server;
  let host: string;

  beforeEach(async () => {
    collector = createServer((_request, response) => {
      response.writeHead(400).end();
    });
    await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
    host = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      collector.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it('resolves the shutdown instead of rejecting the failed flush', async () => {
    // A rejection here escapes through `gracefulExit`'s unawaited exit hook as
    // an uncaught exception, so a command that already reported success exits 1.
    const telemetry = await initServerTelemetry({
      collector: { hosts: host },
      logging: { enabled: false },
      metrics: { enabled: false },
    });

    trace.getTracer('test').startSpan('probe').end();

    await expect(telemetry.shutdown()).resolves.toBeUndefined();
  });
});
