import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import { mimesis, type Envelope, type Mimesis, type SpanBuilder } from '@noemata/mimesis';
import type {
  SyntheticLog,
  SyntheticMetricPoint,
  SyntheticSpan,
  TelemetryDataset,
} from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';

const SCOPE_NAME = 'noemata.integration';

/** Converts a synthetic telemetry dataset into OTLP envelopes with Mimesis. */
export function datasetToEnvelopes(
  dataset: TelemetryDataset,
  generator: Mimesis = mimesis({ seed: 1 }),
): Envelope[] {
  return [
    ...dataset.spans.flatMap((span) => spanToEnvelopes(generator, span)),
    ...(dataset.logs ?? []).flatMap((log) => logToEnvelopes(generator, log)),
    ...(dataset.metrics ?? []).flatMap((metric) => metricToEnvelopes(generator, metric)),
  ];
}

/**
 * Build a {@link SpanBuilder} for a span and recursively attach its children.
 * Serialization is deferred to the caller so the root assigns one trace id that
 * the whole subtree inherits, and each child is linked via its parent's span id.
 */
function buildSpanBuilder(generator: Mimesis, span: SyntheticSpan): SpanBuilder {
  let builder = generator
    .resource({ [ATTR_SERVICE_NAME]: span.service })
    .scope({ name: SCOPE_NAME })
    .span({ name: span.name, kind: span.kind })
    .start(span.startMs)
    .duration(span.durationMs);

  if (span.attributes) {
    builder = builder.attributes(span.attributes);
  }
  if (span.status === 'ok') {
    builder = builder.ok();
  } else if (span.status === 'error') {
    builder = builder.error();
  }
  for (const child of span.children ?? []) {
    builder = builder.children(buildSpanBuilder(generator, child));
  }

  return builder;
}

function spanToEnvelopes(generator: Mimesis, span: SyntheticSpan): Envelope[] {
  // Serialize from the root: the tree shares one trace id and children inherit
  // their parent's span id as `ParentSpanId`.
  return buildSpanBuilder(generator, span).serialize();
}

function logToEnvelopes(generator: Mimesis, log: SyntheticLog): Envelope[] {
  let builder = generator
    .resource({ [ATTR_SERVICE_NAME]: log.service, ...log.resourceAttributes })
    .scope(log.scope ?? { name: SCOPE_NAME })
    .log()
    .timestamp(log.timestampMs)
    .severity(log.severity)
    .body(log.body);

  if (log.attributes) {
    builder = builder.attributes(log.attributes);
  }
  if (log.eventName !== undefined) {
    builder = builder.eventName(log.eventName);
  }
  return builder.serialize();
}

function metricToEnvelopes(generator: Mimesis, metric: SyntheticMetricPoint): Envelope[] {
  const scope = generator
    .resource({ [ATTR_SERVICE_NAME]: metric.service })
    .scope(metric.scope ?? { name: SCOPE_NAME });
  const init = { name: metric.metric, unit: metric.unit ?? '1' };
  const shape = <T extends PointBuilder>(point: T): T =>
    withStart(withAttributes(point, metric.attributes), metric.startTimeMs);

  switch (metric.kind) {
    case 'sum': {
      const point = scope.counter(init).point(metric.timestampMs).value(metric.value);
      return shape(point).serialize();
    }
    case 'gauge': {
      const point = scope.gauge(init).point(metric.timestampMs).value(metric.value);
      return shape(point).serialize();
    }
    case 'histogram': {
      const point = scope
        .histogram({ ...init, bounds: metric.bounds })
        .point(metric.timestampMs)
        .observations(metric.observations);
      return shape(point).serialize();
    }
    case 'summary': {
      let point = scope
        .summary(init)
        .point(metric.timestampMs)
        .count(BigInt(metric.count))
        .sum(metric.sum);
      for (const { quantile, value } of metric.quantiles) {
        point = point.quantile(quantile, value);
      }
      return shape(point).serialize();
    }
    case 'expHistogram': {
      const point = scope
        .expHistogram(init)
        .point(metric.timestampMs)
        .scale(metric.scale)
        .count(BigInt(metric.count))
        .sum(metric.sum)
        .zeroCount(BigInt(metric.zeroCount))
        .positive(metric.positiveOffset, metric.positiveBucketCounts.map(BigInt))
        .min(metric.min)
        .max(metric.max);
      return shape(point).serialize();
    }
  }
}

/** The point-builder surface every instrument family shares. */
interface PointBuilder {
  attributes(attributes: Record<string, string>): this;
  start(time: number): this;
}

/** Apply optional data-point attributes; every metric point builder exposes `.attributes`. */
function withAttributes<T extends PointBuilder>(
  point: T,
  attributes: Record<string, string> | undefined,
): T {
  return attributes ? point.attributes(attributes) : point;
}

/** Mimesis defaults the start to the point's own time, which is the OTLP convention. */
function withStart<T extends PointBuilder>(point: T, startTimeMs: number | undefined): T {
  return startTimeMs === undefined ? point : point.start(startTimeMs);
}
