import type { LogRecordExporter } from '@opentelemetry/sdk-logs';
import type { OTLPProtocol } from '../../shared/config/telemetry_config.ts';

/**
 * Create a log record exporter for the given OTLP protocol and endpoint URL.
 */
export async function createLogExporter(
  protocol: OTLPProtocol,
  url: string,
): Promise<LogRecordExporter> {
  switch (protocol) {
    case 'grpc': {
      const { OTLPLogExporter } = await import('@opentelemetry/exporter-logs-otlp-grpc');
      return new OTLPLogExporter({ url });
    }
    case 'http/protobuf': {
      const { OTLPLogExporter } = await import('@opentelemetry/exporter-logs-otlp-proto');
      return new OTLPLogExporter({ url: `${url}/v1/logs` });
    }
    case 'http/json': {
      const { OTLPLogExporter } = await import('@opentelemetry/exporter-logs-otlp-http');
      return new OTLPLogExporter({ url: `${url}/v1/logs` });
    }
  }
}
