import {
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_NAMESPACE,
  ATTR_TELEMETRY_SDK_LANGUAGE,
} from '@opentelemetry/semantic-conventions';
import { merge } from '../stream/merge.ts';
import type { Envelope } from '../writer/envelope.ts';
import type { ScenarioDefinition } from './types.ts';

const SPIKE_PERIOD_MS = 5 * 60_000;
const SPIKE_DURATION_MS = 60_000;
const BASE_LATENCY_MS: [number, number] = [20, 100];
const SPIKE_LATENCY_MS: [number, number] = [800, 2500];
const SPIKE_ERROR_RATE = 0.2;
const BASE_ERROR_RATE = 0.01;

export const noisyNeighbor: ScenarioDefinition = {
  name: 'noisy_neighbor',
  description:
    'Service with periodic latency + error spikes: every 5 min a 1-min window of degraded performance. Good for visualisation demos and alert testing.',

  run(ctx) {
    const orders = ctx.mimesis.resource({
      [ATTR_SERVICE_NAME]: 'orders',
      [ATTR_SERVICE_NAMESPACE]: 'shop',
      'host.name': 'orders-noisy-0',
      'deployment.environment.name': 'production',
      [ATTR_TELEMETRY_SDK_LANGUAGE]: 'python',
    });
    const traceScope = orders.scope({
      name: 'opentelemetry.instrumentation.flask',
      version: '0.45b0',
    });
    const metricScope = orders.scope({ name: 'orders.metrics' });
    const latency = metricScope.histogram({
      name: 'http.server.duration',
      unit: 'ms',
      bounds: [10, 50, 100, 250, 500, 1000, 2500, 5000],
    });

    return merge(
      ctx
        .every('10s')
        .rate(15)
        .generator((ts) => {
          const inSpike = ts % SPIKE_PERIOD_MS < SPIKE_DURATION_MS;
          const [minMs, maxMs] = inSpike ? SPIKE_LATENCY_MS : BASE_LATENCY_MS;
          const errorRate = inSpike ? SPIKE_ERROR_RATE : BASE_ERROR_RATE;
          const dur = ctx.rand.int(minMs, maxMs);
          const errored = ctx.rand.next() < errorRate;
          const status = errored ? 503 : 200;
          const items: Envelope[] = [];

          const span = traceScope
            .span({ name: 'GET /orders/:id', kind: 'server' })
            .start(ts)
            .duration(dur)
            .attributes({
              [ATTR_HTTP_REQUEST_METHOD]: 'GET',
              [ATTR_HTTP_ROUTE]: '/orders/:id',
              [ATTR_HTTP_RESPONSE_STATUS_CODE]: status,
              'noisy.spike': inSpike,
            });
          if (errored) {
            span.error('Upstream timeout');
          } else {
            span.ok();
          }
          items.push(...span.serialize());

          items.push(
            ...latency
              .point(ts)
              .observe(dur)
              .attributes({
                [ATTR_HTTP_RESPONSE_STATUS_CODE]: status,
              })
              .serialize(),
          );

          return items;
        }),
    );
  },
};
