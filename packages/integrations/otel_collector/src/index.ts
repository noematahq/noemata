import { defineIntegration, type ProbeResult } from '@noemata/integration-sdk';

interface OTelCollectorMeta {
  hosts: string;
}

/**
 * Ships the `@otel_collector` frame pack: dashboards over the collector's own
 * internal telemetry (pipeline throughput per receiver, processor and exporter,
 * refused and failed items, sending-queue saturation, process health, and the
 * collector's own logs).
 *
 * No collector config is contributed: the managed collector already routes its
 * internal metrics and logs through its own OTLP receiver into ClickHouse, and
 * an external collector configured the same way lands in the same tables.
 * Availability is therefore gated on a ClickHouse database, like the
 * `opentelemetry` pack.
 */
export default defineIntegration({
  async probe(ctx): Promise<ProbeResult<OTelCollectorMeta>> {
    const hosts = ctx.database?.clickhouse?.hosts;
    if (!hosts) {
      return { available: false };
    }
    return {
      available: true,
      capabilities: ['self-telemetry'],
      detail: `Collector self-telemetry in the ClickHouse database at ${hosts}`,
      meta: { hosts },
    };
  },

  contribute() {
    return {};
  },
});
