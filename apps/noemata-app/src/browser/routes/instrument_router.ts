import type { AnyRouter } from '@tanstack/react-router';
import {
  getMeter,
  startSpan,
  SpanStatusCode,
  type Span,
  METER_SCOPE_BROWSER,
  METRIC_BROWSER_NAVIGATION,
} from '@noemata/telemetry';
import { ATTR_HTTP_ROUTE } from '@noemata/telemetry/semconv';

const ATTR_ROUTE_FROM = 'noemata.route.from';
const ATTR_ROUTE_TO = 'noemata.route.to';

const navigationDuration = getMeter(METER_SCOPE_BROWSER).histogram(METRIC_BROWSER_NAVIGATION, {
  description: 'SPA route-transition duration',
  unit: 'ms',
});

/**
 * Trace SPA navigations as `router.navigate` spans (started on navigate,
 * ended on resolve) and record a navigation-duration metric keyed by the
 * matched route template (low cardinality — the actual pathname, which
 * may contain ids, only goes on the span). Returns a teardown that
 * unsubscribes and closes any in-flight span.
 */
export function instrumentRouter(router: AnyRouter): () => void {
  let navigationSpan: Span | undefined;
  let startedAt = 0;

  const unsubscribeBefore = router.subscribe('onBeforeNavigate', (event) => {
    // A new navigation supersedes any in-flight one.
    navigationSpan?.end();
    startedAt = performance.now();
    navigationSpan = startSpan('router.navigate', {
      scope: METER_SCOPE_BROWSER,
      attributes: {
        [ATTR_ROUTE_FROM]: event.fromLocation?.pathname,
        [ATTR_ROUTE_TO]: event.toLocation.pathname,
      },
    });
  });

  const unsubscribeResolved = router.subscribe('onResolved', () => {
    if (!navigationSpan) {
      return;
    }
    const routeId = router.state.matches.at(-1)?.routeId;
    if (routeId) {
      navigationSpan.setAttribute(ATTR_HTTP_ROUTE, String(routeId));
    }
    navigationSpan.setStatus({ code: SpanStatusCode.OK });
    navigationSpan.end();
    navigationSpan = undefined;

    navigationDuration.record(
      performance.now() - startedAt,
      routeId ? { [ATTR_HTTP_ROUTE]: String(routeId) } : {},
    );
  });

  return () => {
    unsubscribeBefore();
    unsubscribeResolved();
    navigationSpan?.end();
  };
}
