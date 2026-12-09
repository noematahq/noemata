import {
  ATTR_DB_SYSTEM_NAME,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_NAMESPACE,
  ATTR_TELEMETRY_SDK_LANGUAGE,
} from '@opentelemetry/semantic-conventions';
import type { Mimesis } from '../mimesis.ts';
import type { ScopeBuilder } from '../builders/scope_builder.ts';
import type { ScenarioDefinition } from './types.ts';

function service(m: Mimesis, name: string, language: string, scopeName: string): ScopeBuilder {
  return m
    .resource({
      [ATTR_SERVICE_NAME]: name,
      [ATTR_SERVICE_NAMESPACE]: 'shop',
      'host.name': `${name}-${language}-0`,
      'deployment.environment.name': 'production',
      [ATTR_TELEMETRY_SDK_LANGUAGE]: language,
    })
    .scope({ name: scopeName });
}

export const serviceTopology: ScenarioDefinition = {
  name: 'service_topology',
  description:
    'Four-service chain (frontend → cart → orders → inventory) emitting parent-child spans. Each service uses a different language/SDK.',

  run(ctx) {
    const m = ctx.mimesis;
    const frontend = service(m, 'frontend', 'javascript', '@opentelemetry/instrumentation-express');
    const cart = service(m, 'cart', 'java', 'io.opentelemetry.spring-boot');
    const orders = service(m, 'orders', 'python', 'opentelemetry.instrumentation.flask');
    const inventory = service(
      m,
      'inventory',
      'go',
      'go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp',
    );

    return ctx
      .every('30s')
      .rate(10)
      .generator((ts) => {
        const slowPath = ctx.rand.next() < 0.1;
        const dbLatency = slowPath ? ctx.rand.int(200, 600) : ctx.rand.int(5, 25);
        const ordersLatency = dbLatency + ctx.rand.int(2, 15);
        const cartLatency = ordersLatency + ctx.rand.int(5, 25);
        const frontendLatency = cartLatency + ctx.rand.int(10, 40);

        const dbSpan = inventory
          .span({ name: 'SELECT inventory.items', kind: 'client' })
          .start(ts + frontendLatency - dbLatency)
          .duration(dbLatency)
          .attributes({
            [ATTR_DB_SYSTEM_NAME]: 'postgresql',
            [ATTR_SERVER_ADDRESS]: 'inventory-db.shop.svc',
          })
          .ok();

        const ordersSpan = orders
          .span({ name: 'GET /orders/:id', kind: 'server' })
          .start(ts + frontendLatency - ordersLatency)
          .duration(ordersLatency)
          .attributes({
            [ATTR_HTTP_REQUEST_METHOD]: 'GET',
            [ATTR_HTTP_ROUTE]: '/orders/:id',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: 200,
          })
          .ok()
          .children(dbSpan);

        const cartSpan = cart
          .span({ name: 'POST /cart/checkout', kind: 'server' })
          .start(ts + frontendLatency - cartLatency)
          .duration(cartLatency)
          .attributes({
            [ATTR_HTTP_REQUEST_METHOD]: 'POST',
            [ATTR_HTTP_ROUTE]: '/cart/checkout',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: 200,
          })
          .ok()
          .children(ordersSpan);

        const rootSpan = frontend
          .span({ name: 'GET /checkout', kind: 'server' })
          .start(ts)
          .duration(frontendLatency)
          .attributes({
            [ATTR_HTTP_REQUEST_METHOD]: 'GET',
            [ATTR_HTTP_ROUTE]: '/checkout',
            [ATTR_HTTP_RESPONSE_STATUS_CODE]: 200,
          })
          .ok()
          .children(cartSpan);

        return rootSpan.serialize();
      });
  },
};
