import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';
import type { OTLPProtocol } from '../../shared/config/telemetry_config.ts';

/**
 * Create a metrics exporter for the given OTLP protocol and endpoint URL.
 */
export async function createMetricExporter(
  protocol: OTLPProtocol,
  url: string,
): Promise<PushMetricExporter> {
  switch (protocol) {
    case 'grpc': {
      const { OTLPMetricExporter } = await import('@opentelemetry/exporter-metrics-otlp-grpc');
      return new OTLPMetricExporter({ url });
    }
    case 'http/protobuf': {
      const { OTLPMetricExporter } = await import('@opentelemetry/exporter-metrics-otlp-proto');
      return new OTLPMetricExporter({ url: `${url}/v1/metrics` });
    }
    case 'http/json': {
      const { OTLPMetricExporter } = await import('@opentelemetry/exporter-metrics-otlp-http');
      return new OTLPMetricExporter({ url: `${url}/v1/metrics` });
    }
  }
}
