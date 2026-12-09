import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { context, metrics, propagation, trace } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import { afterEach, expect, it } from 'vitest';
import {
  measureQueryWork,
  measureQueryParse,
  recordQueryCacheLookup,
  recordQueryTemplate,
  resetMeterCache,
  withComponentContext,
} from '../shared/index.ts';
import { initServerTelemetry } from './init_server_telemetry.ts';

interface MetricPayload {
  resourceMetrics: {
    scopeMetrics: {
      metrics: {
        name: string;
        unit: string;
        histogram?: {
          dataPoints: {
            count: string;
            sum: number;
            attributes: { key: string; value: { stringValue: string } }[];
          }[];
        };
      }[];
    }[];
  }[];
}

afterEach(() => {
  metrics.disable();
  trace.disable();
  logs.disable();
  context.disable();
  propagation.disable();
  resetMeterCache();
});

it.each([undefined, false, true])(
  'exports query timings with preparation diagnostics set to %s',
  async (preparation) => {
    const batches: MetricPayload[] = [];
    const collector = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) {
        chunks.push(Buffer.from(chunk));
      }
      if (request.url === '/v1/metrics') {
        batches.push(JSON.parse(Buffer.concat(chunks).toString()) as MetricPayload);
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
    await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
    try {
      const telemetry = await initServerTelemetry({
        collector: {
          hosts: `http://127.0.0.1:${(collector.address() as AddressInfo).port}`,
          protocol: 'http/json',
        },
        tracing: { enabled: false },
        logging: { enabled: false },
        metrics: { export_interval_millis: 60_000, query_preparation: preparation },
      });
      try {
        const value = withComponentContext('workflow', () =>
          measureQueryWork('compile', () =>
            Array.from({ length: 100_000 }, (_, index) => Math.sqrt(index)).reduce(
              (sum, item) => sum + item,
              0,
            ),
          ),
        );
        expect(value).toBeGreaterThan(0);
        measureQueryParse('statement', () => 42);
        recordQueryCacheLookup('expression', 'hit');
        recordQueryTemplate('compose');
      } finally {
        await telemetry.shutdown();
      }
      const exported = batches
        .flatMap((batch) => batch.resourceMetrics)
        .flatMap((resource) => resource.scopeMetrics)
        .flatMap((scope) => scope.metrics);
      const points = exported
        .filter((metric) => metric.name.startsWith('noemata.query.work.'))
        .map((metric) => ({
          name: metric.name,
          unit: metric.unit,
          points: metric
            .histogram!.dataPoints.filter((point) =>
              point.attributes.some(
                ({ key, value }) =>
                  key === 'noemata.query.phase' && value.stringValue === 'compile',
              ),
            )
            .map((point) => ({
              count: Number(point.count),
              positive: point.sum > 0,
              attributes: Object.fromEntries(
                point.attributes.map(({ key, value }) => [key, value.stringValue]),
              ),
            })),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      expect(
        exported
          .filter(
            (metric) =>
              !metric.name.startsWith('noemata.query.work.') &&
              metric.name.startsWith('noemata.query.'),
          )
          .map((metric) => metric.name)
          .sort(),
      ).toEqual(
        preparation === true
          ? [
              'noemata.query.cache.lookups',
              'noemata.query.sql.parses',
              'noemata.query.template.operations',
            ]
          : [],
      );
      expect(
        exported.some((metric) =>
          metric.histogram?.dataPoints.some((point) =>
            point.attributes.some(
              ({ key, value }) => key === 'noemata.query.phase' && value.stringValue === 'parse',
            ),
          ),
        ),
      ).toBe(preparation === true);
      const expected = {
        unit: 's',
        points: [
          {
            count: 1,
            positive: true,
            attributes: {
              'noemata.component': 'workflow',
              'noemata.query.phase': 'compile',
              'noemata.query.outcome': 'ok',
            },
          },
        ],
      };
      expect(points).toEqual([
        { name: 'noemata.query.work.cpu.time', ...expected },
        { name: 'noemata.query.work.duration', ...expected },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        collector.close((error) => (error ? reject(error) : resolve())),
      );
    }
  },
);
