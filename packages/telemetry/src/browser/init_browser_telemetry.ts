// NOTE(bundle): the OTel trace/log SDK (~57 kB gz incl. zone.js) is load-
// bearing in every mode since the in-memory TelemetryCapture became always-on:
// the tracer/logger providers must exist even with no collector configured, so
// these static imports cannot be gated behind `merged.enabled` anymore. The
// exporters and sdk-metrics are the remaining candidates for a lazy import
// taken only when endpoints are configured — but keep the trace SDK and
// auto-instrumentations eager: deferring them loses the document-load span and
// drops trace-context (`traceparent`) propagation on the bootstrap fetches
// that fire before a lazy chunk could load.
import { WebTracerProvider, BatchSpanProcessor } from '@opentelemetry/sdk-trace-web';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import {
  LoggerProvider,
  BatchLogRecordProcessor,
  ConsoleLogRecordExporter,
} from '@opentelemetry/sdk-logs';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { metrics, propagation } from '@opentelemetry/api';
import { logs } from '@opentelemetry/api-logs';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { getWebAutoInstrumentations } from '@opentelemetry/auto-instrumentations-web';
import { ZoneContextManager } from '@opentelemetry/context-zone';
import { enableQueryWorkMetrics } from '../shared/metrics/query_work.ts';
import type { TelemetryConfig } from '../shared/config/telemetry_config.ts';
import { mergeTelemetryConfig } from '../shared/config/merge_telemetry_config.ts';
import { parseHosts } from '../shared/config/parse_hosts.ts';
import { createTelemetryResource } from '../shared/config/create_telemetry_resource.ts';
import { withDeltaObservableGauges } from '../shared/metrics/delta_observable_gauges.ts';
import { setStatementPolicy } from '../shared/tracing/statement_capture.ts';
import { ExportElisionSpanProcessor } from '../shared/tracing/export_elision.ts';
import { NodeContextSpanProcessor } from '../shared/tracing/node_context.ts';
import { omittingScopes } from '../shared/tracing/scope_filter.ts';
import {
  ATTR_BROWSER_NAME,
  ATTR_BROWSER_VERSION,
  ATTR_NOEMATA_HEADLESS,
  ATTR_OS_NAME,
  ATTR_SESSION_ID,
} from '../shared/semconv.ts';
import type { TelemetryHandle } from '../shared/telemetry_types.ts';
import { BrowserLoggerProvider } from './logging/browser_logger_provider.ts';
import { getTelemetryCapture } from './capture/get_telemetry_capture.ts';
import { registerGlobalErrorHandlers } from './global_errors.ts';
import { registerLongTaskObserver } from './long_tasks.ts';
import {
  RunIdLogRecordProcessor,
  RunIdSpanProcessor,
  type RunIdSource,
} from './run_id_processors.ts';
import { getSessionId } from './session_id.ts';
import { parseUserAgent } from './user_agent.ts';
import { registerWebVitals } from './web_vitals.ts';

/**
 * Scope names of the web auto-instrumentations. The in-memory capture skips
 * their spans; configured exporters still receive them.
 */
const AUTO_INSTRUMENTATION_SCOPES: ReadonlySet<string> = new Set([
  '@opentelemetry/instrumentation-document-load',
  '@opentelemetry/instrumentation-fetch',
  '@opentelemetry/instrumentation-user-interaction',
  '@opentelemetry/instrumentation-xml-http-request',
]);

/**
 * Resolve a configured collector host to an absolute URL.
 *
 * A root-relative host means the server's OTLP proxy, which is same-origin by
 * construction; the server emits it as a path because only the browser knows
 * the origin it was actually served from. OTLP exporters need an absolute URL,
 * so anchor it here. Absolute hosts are passed through untouched.
 */
function resolveEndpoint(host: string): string {
  return host.startsWith('/') ? `${window.location.origin}${host}` : host;
}

export interface BrowserTelemetryOptions {
  /**
   * Id of the CLI run driving the page, stamped on every span and log record.
   * `null` for an entry point no CLI render can load (tests, Storybook).
   */
  runId: RunIdSource | null;
  /**
   * URLs that the fetch instrumentation does not trace. Its span ends when the
   * response body ends, so a long-lived stream would hold one span open for
   * as long as the tab stays connected.
   */
  untracedURLs: readonly RegExp[];
}

export interface BrowserTelemetryHandle extends TelemetryHandle {
  /** Export every buffered span, log record and metric without shutting down. */
  forceFlush(): Promise<void>;
}

/**
 * Initialize browser-side OTel telemetry (tracing + logging).
 *
 * Merges `config.browser` overrides into the base config. Uses
 * OTLP/HTTP (JSON) — the only protocol available in browsers.
 * Returns a {@link TelemetryHandle} with a logger and shutdown callback,
 * matching the server-side `initTelemetry` pattern.
 *
 * The tracer and logger providers are registered UNCONDITIONALLY:
 * `enabled` / `collector.hosts` gate what is exported, not what is
 * recorded. Every span and log record is retained in the bounded
 * in-page {@link getTelemetryCapture} buffer for local diagnostic
 * surfaces (the debug panel), and never leaves the page unless
 * exporters are configured. Metrics have no local consumer and stay
 * fully gated on endpoints.
 *
 * Node test processes that load this module must set
 * `globalThis.__Zone_disable_EventTarget = true` before zone.js loads. Without
 * the flag, zone.js patches Node's `EventTarget`; the patch breaks
 * `MessagePort.on('message')` and prevents `Worker`s from starting. Frames
 * tests set the flag in `packages/frames/src/vitest.zone.setup.ts`.
 */
export function initBrowserTelemetry(
  config: TelemetryConfig | undefined,
  options: BrowserTelemetryOptions,
): BrowserTelemetryHandle {
  const merged = mergeTelemetryConfig(config, config?.browser);

  setStatementPolicy(merged.tracing?.statement);

  const loggerProvider = new BrowserLoggerProvider({
    level: merged.logging?.level ?? 'info',
  });

  const logger = loggerProvider.get();

  const isEnabled = merged.enabled;
  const hosts = isEnabled ? merged.collector?.hosts : undefined;
  const endpoints = parseHosts(hosts).map(resolveEndpoint);

  const ua = parseUserAgent();
  const resource = createTelemetryResource(
    'browser',
    {
      ...merged.attributes,
      [ATTR_SESSION_ID]: getSessionId(),
      [ATTR_BROWSER_NAME]: ua.browserName,
      [ATTR_BROWSER_VERSION]: ua.browserVersion,
      [ATTR_OS_NAME]: ua.osName,
      [ATTR_NOEMATA_HEADLESS]: isHeadless(options.runId) ? true : undefined,
    },
    {
      serviceVersion: merged.service_version,
      buildId: merged.build_id,
      environment: merged.environment,
    },
  );
  const providers: Array<{ forceFlush(): Promise<void>; shutdown(): Promise<void> }> = [];
  const teardowns: Array<() => void> = [];
  const capture = getTelemetryCapture();

  if (merged.tracing?.enabled !== false) {
    const tracerProvider = new WebTracerProvider({
      resource,
      spanProcessors: [
        new NodeContextSpanProcessor(),
        ...(options.runId ? [new RunIdSpanProcessor(options.runId)] : []),
        omittingScopes(capture.spanProcessor, AUTO_INSTRUMENTATION_SCOPES),
        ...endpoints.map((endpoint) => {
          return new ExportElisionSpanProcessor(
            new BatchSpanProcessor(
              new OTLPTraceExporter({
                url: `${endpoint}/v1/traces`,
              }),
            ),
          );
        }),
      ],
    });

    // The ZoneContextManager is always needed — it propagates the node
    // telemetry context so query/error spans carry `noemata.node.id` for the
    // debug panel, whether or not anything is exported.
    tracerProvider.register({
      contextManager: new ZoneContextManager(),
    });

    providers.push(tracerProvider);

    // Register web auto-instrumentation and the W3C propagator only when a
    // collector is configured. Without a collector, they would patch global
    // fetch/XHR and inject `traceparent` on requests without exporting spans.
    if (endpoints.length > 0) {
      propagation.setGlobalPropagator(new W3CTraceContextPropagator());
      registerInstrumentations({
        tracerProvider,
        instrumentations: [
          getWebAutoInstrumentations({
            '@opentelemetry/instrumentation-fetch': { ignoreUrls: [...options.untracedURLs] },
          }),
        ],
      });
    }
  }

  if (merged.logging?.enabled !== false) {
    const otelLoggerProvider = new LoggerProvider({
      resource,
      processors: [
        ...(options.runId ? [new RunIdLogRecordProcessor(options.runId)] : []),
        capture.logRecordProcessor,
        ...endpoints.flatMap((endpoint) => {
          return [
            new BatchLogRecordProcessor({ exporter: new ConsoleLogRecordExporter() }),
            new BatchLogRecordProcessor({
              exporter: new OTLPLogExporter({ url: `${endpoint}/v1/logs` }),
            }),
          ];
        }),
      ],
    });

    logs.setGlobalLoggerProvider(otelLoggerProvider);

    providers.push(otelLoggerProvider);
  }

  // Metrics stay endpoint-gated: with no exporter they'd record into the
  // void, and the web-vitals observers would run for nothing.
  if (endpoints.length > 0 && merged.metrics?.enabled !== false) {
    const meterProvider = new MeterProvider({
      resource,
      readers: endpoints.map((endpoint) => {
        return new PeriodicExportingMetricReader({
          exporter: withDeltaObservableGauges(
            new OTLPMetricExporter({
              url: `${endpoint}/v1/metrics`,
            }),
          ),
          exportIntervalMillis: merged.metrics?.export_interval_millis ?? 60_000,
        });
      }),
    });

    metrics.setGlobalMeterProvider(meterProvider);
    providers.push(meterProvider);
    teardowns.push(enableQueryWorkMetrics(null, merged.metrics?.query_preparation === true));

    // Collect web vitals and, on page hide, record them and then force a
    // flush — periodic export would otherwise miss them on a closing tab.
    // registerWebVitals records the vitals before invoking this callback,
    // so they're included in the flush. Best-effort: the browser may
    // discard the tab before the request completes.
    teardowns.push(registerWebVitals(() => void meterProvider.forceFlush()));
    teardowns.push(
      registerLongTaskObserver(
        () => undefined,
        () => void meterProvider.forceFlush(),
      ),
    );
  }

  teardowns.push(registerGlobalErrorHandlers());

  return {
    logger,
    resourceAttributes: { ...resource.attributes },
    async forceFlush() {
      await Promise.all(providers.map((p) => p.forceFlush()));
    },
    async shutdown() {
      await Promise.all(providers.map((p) => p.shutdown()));
      for (const teardown of teardowns) {
        teardown();
      }
    },
  };
}

/** A CLI render, or a browser that reports it is under automation. */
function isHeadless(runId: RunIdSource | null): boolean {
  if (runId !== null && runId() !== undefined) {
    return true;
  }
  return typeof navigator !== 'undefined' && navigator.webdriver;
}
