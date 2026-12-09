import type { TelemetryConfig } from '@noemata/telemetry';
import { mergeTelemetryConfig, parseHosts } from '@noemata/telemetry';
import { OTLPUpstreamConfigError } from './otlp_errors.ts';

const CONFIG_KEY = 'telemetry.collector.hosts';
const PROTOCOL_CONFIG_KEY = 'telemetry.collector.protocol';

/**
 * The collector the OTLP proxy forwards browser telemetry to, or `null` when
 * the proxy is off — telemetry disabled outright, or no collector configured.
 *
 * The *address* is the server's view of the config, since the server process is
 * what has to reach the collector; `telemetry.browser` is the view the proxy
 * replaces. Whether the proxy runs at all, though, follows only the global
 * switch: `telemetry.server` governs the server's own exports, and turning
 * those off is no reason to stop carrying the browser's.
 *
 * @throws {OTLPUpstreamConfigError} if the config names more than one host, or
 * one the proxy can't forward to over HTTP.
 */
export function resolveOTLPUpstream(telemetry: TelemetryConfig | undefined): string | null {
  if (telemetry?.enabled === false) {
    return null;
  }

  const merged = mergeTelemetryConfig(telemetry, telemetry?.server);

  const hosts = parseHosts(merged.collector?.hosts);
  if (hosts.length === 0) {
    return null;
  }

  if (hosts.length > 1) {
    throw new OTLPUpstreamConfigError(
      `The OTLP proxy needs exactly one collector to forward to, but ${CONFIG_KEY} names ${hosts.length} (${hosts.join(', ')}). ` +
        `Fanning out is the collector's job — point ${CONFIG_KEY} at a single collector and let it route onwards.`,
    );
  }

  if (merged.collector?.protocol === 'grpc') {
    throw new OTLPUpstreamConfigError(
      `The OTLP proxy forwards over HTTP, but ${PROTOCOL_CONFIG_KEY} is 'grpc'. ` +
        `Point ${CONFIG_KEY} at the collector's OTLP/HTTP receiver (port 4318 by default) and set ${PROTOCOL_CONFIG_KEY} to 'http/protobuf' or 'http/json'.`,
    );
  }

  const host = hosts[0];
  let url: URL;
  try {
    url = new URL(host);
  } catch (cause) {
    throw new OTLPUpstreamConfigError(`${CONFIG_KEY} is not a valid URL: ${host}`, { cause });
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new OTLPUpstreamConfigError(
      `The OTLP proxy can only forward to http:// or https:// collectors, but ${CONFIG_KEY} is ${host}.`,
    );
  }

  return host;
}
