import { defineIntegration, type ProbeResult } from '@noemata/integration-sdk';

interface OpenTelemetryMeta {
  hosts: string;
}

/**
 * Installs reusable semantic views and dashboards for OpenTelemetry data.
 * Other packs can import the page-less views without importing the dashboards.
 * The integration adds no collector configuration. Its probe reports whether
 * a ClickHouse database is configured.
 */
export default defineIntegration({
  async probe(ctx): Promise<ProbeResult<OpenTelemetryMeta>> {
    const hosts = ctx.database?.clickhouse?.hosts;
    if (!hosts) {
      return { available: false };
    }
    return {
      available: true,
      capabilities: ['otel-tables'],
      detail: `OpenTelemetry tables in the ClickHouse database at ${hosts}`,
      meta: { hosts },
    };
  },

  contribute() {
    return {};
  },
});
