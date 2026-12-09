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

export const mixedSignals: ScenarioDefinition = {
  name: 'mixed_signals',
  description:
    'One Python service emitting traces, logs, and metrics (counter + histogram) in lockstep — useful for verifying multi-signal correlation.',

  run(ctx) {
    const orders = ctx.mimesis.resource({
      [ATTR_SERVICE_NAME]: 'orders',
      [ATTR_SERVICE_NAMESPACE]: 'shop',
      'host.name': 'orders-7c9f4',
      'deployment.environment.name': 'production',
      [ATTR_TELEMETRY_SDK_LANGUAGE]: 'python',
    });
    const traceScope = orders.scope({
      name: 'opentelemetry.instrumentation.flask',
      version: '0.45b0',
    });
    const logScope = orders.scope({ name: 'orders.app' });
    const metricScope = orders.scope({ name: 'orders.metrics', version: '1.0' });

    const requests = metricScope.counter({
      name: 'http.server.request.count',
      unit: '1',
    });
    const duration = metricScope.histogram({
      name: 'http.server.duration',
      unit: 'ms',
      bounds: [10, 50, 100, 500, 1000, 5000],
    });
    const inflight = metricScope.upDownCounter({
      name: 'http.server.active_requests',
      unit: '{request}',
    });

    const tickStream = ctx.every('10s');

    const traceLogStream = tickStream.rate(5).generator((ts) => {
      const dur = ctx.rand.int(10, 800);
      const errored = ctx.rand.next() < 0.05;
      const status = errored ? 500 : 200;
      const items: Envelope[] = [];

      const span = traceScope
        .span({ name: 'GET /orders/:id', kind: 'server' })
        .start(ts)
        .duration(dur)
        .attributes({
          [ATTR_HTTP_REQUEST_METHOD]: 'GET',
          [ATTR_HTTP_ROUTE]: '/orders/:id',
          [ATTR_HTTP_RESPONSE_STATUS_CODE]: status,
        });
      if (errored) {
        span.error('Internal server error');
      } else {
        span.ok();
      }
      items.push(...span.serialize());

      const logBuilder = logScope.log().timestamp(ts);
      if (errored) {
        logBuilder.error('GET /orders/:id failed');
      } else {
        logBuilder.info('GET /orders/:id ok');
      }
      items.push(
        ...logBuilder
          .attributes({
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: status,
            duration_ms: dur,
          })
          .serialize(),
      );

      items.push(
        ...requests
          .point(ts)
          .value(1)
          .attributes({
            [ATTR_HTTP_REQUEST_METHOD]: 'GET',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: status,
          })
          .serialize(),
      );
      items.push(
        ...duration
          .point(ts)
          .observe(dur)
          .attributes({ [ATTR_HTTP_REQUEST_METHOD]: 'GET' })
          .serialize(),
      );

      return items;
    });

    const gaugeStream = ctx
      .every('30s')
      .generator((ts) => inflight.point(ts).value(ctx.rand.int(0, 12)).serialize());

    return merge(traceLogStream, gaugeStream);
  },
};
