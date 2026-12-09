# OTel Collector integration

Monitors the OTel Collector itself — the component every other integration
depends on. Installs the `@otel_collector` frame pack; collects nothing,
because the managed collector already reports on itself: `writeCollectorConfig`
(`services/collector/write_config.ts`) configures `service::telemetry` to push
the collector's internal metrics and logs through its own OTLP receiver into
ClickHouse.

What the dashboard answers:

- **Is telemetry flowing?** Items in per receiver vs items out per exporter,
  stacked by signal.
- **Is anything being lost?** Refused (backpressure), failed-in-pipeline,
  failed exports, enqueue failures, scrape errors, processor drops.
- **Is the backend keeping up?** Sending-queue size vs capacity per signal — a
  climbing queue is the early warning before drops.
- **Is the collector itself healthy?** Memory, CPU, allocation churn, uptime,
  restarts (per-boot instance ids), and its own error logs.

Detection is gated on a configured ClickHouse database, like the
`opentelemetry` integration: the frames read `otel_metrics_*` / `otel_logs`
rows that the self-telemetry loop writes. An external collector appears in the
same dashboards once its `service::telemetry` metrics/logs exporters point at
Noemata's OTLP endpoint.

Data reference and view/page inventory: `frames/README.md`.
