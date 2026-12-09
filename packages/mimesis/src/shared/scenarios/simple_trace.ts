import {
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_NAMESPACE,
  ATTR_SERVICE_VERSION,
  ATTR_TELEMETRY_SDK_LANGUAGE,
  ATTR_TELEMETRY_SDK_NAME,
  ATTR_TELEMETRY_SDK_VERSION,
} from '@opentelemetry/semantic-conventions';
import type { ScenarioDefinition } from './types.ts';

interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  route: string;
  minMs: number;
  maxMs: number;
  weight: number;
}

const ROUTES: readonly Route[] = [
  { method: 'GET', route: '/health', minMs: 1, maxMs: 5, weight: 10 },
  { method: 'GET', route: '/orders/:id', minMs: 50, maxMs: 200, weight: 5 },
  { method: 'GET', route: '/orders', minMs: 80, maxMs: 350, weight: 3 },
  { method: 'POST', route: '/orders', minMs: 150, maxMs: 600, weight: 1 },
];

const TOTAL_WEIGHT = ROUTES.reduce((sum, r) => sum + r.weight, 0);

export const simpleTrace: ScenarioDefinition = {
  name: 'simple_trace',
  description:
    'Single Python service serving HTTP requests, ~5% error rate, mix of fast/slow routes.',

  run(ctx) {
    const orders = ctx.mimesis
      .resource({
        [ATTR_SERVICE_NAME]: 'orders',
        [ATTR_SERVICE_NAMESPACE]: 'shop',
        [ATTR_SERVICE_VERSION]: '1.4.2',
        'host.name': 'orders-7c9f4',
        'deployment.environment.name': 'production',
        [ATTR_TELEMETRY_SDK_LANGUAGE]: 'python',
        [ATTR_TELEMETRY_SDK_NAME]: 'opentelemetry',
        [ATTR_TELEMETRY_SDK_VERSION]: '1.27.0',
      })
      .scope({ name: 'opentelemetry.instrumentation.flask', version: '0.45b0' });

    return ctx
      .every('30s')
      .rate(20)
      .generator((ts) => {
        const route = pickWeighted(ctx.rand.next(), ROUTES);
        const duration = ctx.rand.int(route.minMs, route.maxMs);
        const isError = ctx.rand.next() < 0.05;
        const statusCode = isError ? 500 : 200;
        const span = orders
          .span({ name: `${route.method} ${route.route}`, kind: 'server' })
          .start(ts)
          .duration(duration)
          .attributes({
            [ATTR_HTTP_REQUEST_METHOD]: route.method,
            [ATTR_HTTP_ROUTE]: route.route,
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: statusCode,
          });
        if (isError) {
          span.error('Internal server error');
        } else {
          span.ok();
        }
        return span.serialize();
      });
  },
};

function pickWeighted(roll: number, routes: readonly Route[]): Route {
  let target = roll * TOTAL_WEIGHT;
  for (const route of routes) {
    target -= route.weight;
    if (target <= 0) {
      return route;
    }
  }
  return routes[routes.length - 1];
}
