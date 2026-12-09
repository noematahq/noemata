import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PinoInstrumentation } from '@opentelemetry/instrumentation-pino';
import { RuntimeNodeInstrumentation } from '@opentelemetry/instrumentation-runtime-node';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
// The package index also loads `startNodeSDK`, which requires
// `@opentelemetry/configuration` and its 0.56 MB precompiled validator.
import { NodeSDK } from '@opentelemetry/sdk-node/build/src/sdk.js';
import { BatchSpanProcessor, type SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { enableQueryWorkMetrics } from '../shared/metrics/query_work.ts';
import {
  lateBindingLogRecordProcessor,
  lateBindingSpanProcessor,
  markTelemetryRecording,
} from '../shared/capture/late_binding.ts';
import { createTelemetryResource } from '../shared/config/create_telemetry_resource.ts';
import { withDeltaObservableGauges } from '../shared/metrics/delta_observable_gauges.ts';
import { mergeTelemetryConfig } from '../shared/config/merge_telemetry_config.ts';
import { parseHosts } from '../shared/config/parse_hosts.ts';
import type { TelemetryConfig } from '../shared/config/telemetry_config.ts';
import type { TelemetryHandle } from '../shared/telemetry_types.ts';
import { ATTR_NOEMATA_COMPONENT } from '../shared/semconv.ts';
import { ComponentLogRecordProcessor } from '../shared/tracing/component_context.ts';
import { ExportElisionSpanProcessor } from '../shared/tracing/export_elision.ts';
import { NodeContextSpanProcessor } from '../shared/tracing/node_context.ts';
import { RunContextLogRecordProcessor } from '../shared/tracing/run_context.ts';
import { setStatementPolicy } from '../shared/tracing/statement_capture.ts';
import { isSuppressedOutgoingRequest } from '../shared/tracing/suppressed_origins.ts';
import { createLogExporter } from './logging/create_log_exporters.ts';
import type { ServerLogger } from './logging/server_logger_provider.ts';
import { ServerLoggerProvider } from './logging/server_logger_provider.ts';
import { createMetricExporter } from './metrics/create_metric_exporters.ts';
import { registerProcessMetrics } from './metrics/process_metrics.ts';
import { createSampler } from './tracing/create_sampler.ts';
import { readK8sResourceAttributes } from './k8s_resource_attributes.ts';
import { createTraceExporter } from './tracing/create_trace_exporters.ts';

/** Server telemetry handle. */
export interface ServerTelemetryHandle extends TelemetryHandle<ServerLogger> {
  /** Whether spans are exported to a collector. */
  exportsTraces: boolean;
}

function noopHandle(logger: ServerLogger): ServerTelemetryHandle {
  return {
    logger,
    resourceAttributes: null,
    exportsTraces: false,
    async shutdown() {},
  };
}

/**
 * Build the server's context processors.
 *
 * The span processors add node context and allow a telemetry capture to attach.
 * The log processors add run and component context and allow a capture to attach.
 */
function contextProcessors() {
  return {
    spans: [new NodeContextSpanProcessor(), lateBindingSpanProcessor],
    logs: [
      new RunContextLogRecordProcessor(),
      new ComponentLogRecordProcessor(),
      lateBindingLogRecordProcessor,
    ],
  };
}

/**
 * Initialize server telemetry providers, exporters, and instrumentation.
 * The returned handle exposes the logger, resource attributes, and shutdown.
 * Shutdown logs export failures and does not reject.
 */
export async function initServerTelemetry(
  config?: TelemetryConfig,
): Promise<ServerTelemetryHandle> {
  const logger = new ServerLoggerProvider({
    level: config?.logging?.level ?? 'info',
    format: config?.logging?.format,
  }).get();

  const merged = mergeTelemetryConfig(config, config?.server);

  setStatementPolicy(merged.tracing?.statement);

  if (merged.enabled === false) {
    return noopHandle(logger);
  }

  const protocol = merged.collector?.protocol ?? 'http/protobuf';
  const hosts = parseHosts(merged.collector?.hosts);
  const exporting = hosts.length > 0;

  // Configured attributes win over the pod identity read from the environment.
  const resource = createTelemetryResource(
    'server',
    { ...readK8sResourceAttributes(process.env), ...merged.attributes },
    {
      serviceVersion: merged.service_version,
      buildId: merged.build_id,
      environment: merged.environment,
      role: merged.role,
    },
  );

  const tracingEnabled = merged.tracing?.enabled !== false;
  const loggingEnabled = merged.logging?.enabled !== false;
  const metricsEnabled = merged.metrics?.enabled !== false;

  const spanProcessors: SpanProcessor[] = [];
  const logProcessors: BatchLogRecordProcessor[] = [];
  const metricReaders: PeriodicExportingMetricReader[] = [];

  const exporterPromises = hosts.map(async (host) => {
    if (tracingEnabled) {
      const traceExporter = await createTraceExporter(protocol, host);
      spanProcessors.push(
        new ExportElisionSpanProcessor(
          new BatchSpanProcessor(traceExporter, {
            maxQueueSize: merged.tracing?.processor?.max_queue_size,
            maxExportBatchSize: merged.tracing?.processor?.max_export_batch_size,
            scheduledDelayMillis: merged.tracing?.processor?.scheduled_delay_millis,
            exportTimeoutMillis: merged.tracing?.processor?.export_timeout_millis,
          }),
        ),
      );
    }

    if (loggingEnabled) {
      const logExporter = await createLogExporter(protocol, host);
      logProcessors.push(
        new BatchLogRecordProcessor({
          exporter: logExporter,
          maxQueueSize: merged.logging?.processor?.max_queue_size,
          maxExportBatchSize: merged.logging?.processor?.max_export_batch_size,
          scheduledDelayMillis: merged.logging?.processor?.scheduled_delay_millis,
          exportTimeoutMillis: merged.logging?.processor?.export_timeout_millis,
        }),
      );
    }

    if (metricsEnabled) {
      const metricExporter = await createMetricExporter(protocol, host);
      metricReaders.push(
        new PeriodicExportingMetricReader({
          exporter: withDeltaObservableGauges(metricExporter),
          exportIntervalMillis: merged.metrics?.export_interval_millis ?? 60_000,
        }),
      );
    }
  });

  await Promise.all(exporterPromises);

  // Install exporter instrumentation only when a collector is configured.
  const instrumentations = [];

  if (exporting && loggingEnabled) {
    instrumentations.push(new PinoInstrumentation());
  }

  if (exporting && tracingEnabled) {
    instrumentations.push(
      new HttpInstrumentation({
        // Mark inbound requests as API work.
        startIncomingSpanHook: () => ({ [ATTR_NOEMATA_COMPONENT]: 'api' }),
        // ClickHouse channel spans already cover each statement and its summary.
        // The generic span duplicates them and exposes parameters in `http.url`.
        ignoreOutgoingRequestHook: isSuppressedOutgoingRequest,
      }),
    );
  }

  if (exporting && metricsEnabled) {
    instrumentations.push(new RuntimeNodeInstrumentation());
  }

  const context = contextProcessors();
  const sdk = new NodeSDK({
    resource,
    sampler: createSampler(merged.tracing?.sampler),
    // Context processors register providers even when no exporter is configured.
    spanProcessors: [...context.spans, ...spanProcessors],
    logRecordProcessors: [...context.logs, ...logProcessors],
    metricReader: metricReaders.length === 1 ? metricReaders[0] : undefined,
    instrumentations,
    // Resource detection is only needed when telemetry is exported.
    autoDetectResources: exporting,
  });

  sdk.start();
  markTelemetryRecording();
  if (exporting && metricsEnabled) {
    registerProcessMetrics();
  }

  const stopQueryMetrics =
    exporting && metricsEnabled
      ? enableQueryWorkMetrics(() => {
          const usage = process.threadCpuUsage();
          return (usage.user + usage.system) / 1e6;
        }, merged.metrics?.query_preparation === true)
      : undefined;

  return {
    // Return the logger initialized above. Creating another provider would
    // start a second `pino-pretty` worker when the format is `pretty`.
    logger,
    resourceAttributes: { ...resource.attributes },
    exportsTraces: exporting && tracingEnabled,
    async shutdown() {
      stopQueryMetrics?.();
      // A telemetry export failure must not change the process exit status.
      try {
        await sdk.shutdown();
      } catch (error) {
        logger.debug(`Telemetry shutdown failed to flush: ${String(error)}`);
      }
    },
  };
}
