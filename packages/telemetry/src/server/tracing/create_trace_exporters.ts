import type { SpanExporter } from '@opentelemetry/sdk-trace-base';
import type { OTLPProtocol } from '../../shared/config/telemetry_config.ts';

/**
 * Create a trace exporter for the given OTLP protocol and endpoint URL.
 */
export async function createTraceExporter(
  protocol: OTLPProtocol,
  url: string,
): Promise<SpanExporter> {
  switch (protocol) {
    case 'grpc': {
      const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-grpc');
      return new OTLPTraceExporter({ url });
    }
    case 'http/protobuf': {
      const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-proto');
      return new OTLPTraceExporter({ url: `${url}/v1/traces` });
    }
    case 'http/json': {
      const { OTLPTraceExporter } = await import('@opentelemetry/exporter-trace-otlp-http');
      return new OTLPTraceExporter({ url: `${url}/v1/traces` });
    }
  }
}
