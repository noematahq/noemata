# ClickHouse

ClickHouse self-monitoring. Two ingestion paths, one dashboard.

## Scrape ownership

- Managed ClickHouse exposes `/metrics` on loopback port `9363` plus the worktree offset. Set `db.clickhouse.binary.prometheus_port` to override it. The project's collector includes the scraper before the database starts.
- External project databases are not scraped automatically, including localhost port-forwards. The GCP and local demos use the central `otel-collector` as their only scrape owner. Its single replica uses `Recreate` during rollouts.
- Set `integrations.installed.clickhouse.prometheus` to `false` when another collector owns collection. To assign an external target to this collector, set it to `{ "endpoint": "https://clickhouse.example:9363/metrics" }` and remove that target from any other scraper. Metrics URLs support HTTP/HTTPS, ports, paths, and query strings. The scraper sends query strings as scrape parameters. Set `"basic_auth": true` to read `CLICKHOUSE_PROMETHEUS_USERNAME` and `CLICKHOUSE_PROMETHEUS_PASSWORD` from the collector environment as credentials. Configure other authentication in collector overrides.
- ClickHouse Cloud serves metrics through its API. Set `"basic_auth": true` and provide an API key ID and secret in `CLICKHOUSE_PROMETHEUS_USERNAME` and `CLICKHOUSE_PROMETHEUS_PASSWORD`:

  ```json
  {
    "prometheus": {
      "endpoint": "https://api.clickhouse.cloud/v1/organizations/<org id>/services/<service id>/prometheus?filtered_metrics=true",
      "basic_auth": true
    }
  }
  ```

  The scrape sets `honor_labels: true` to preserve the Cloud API's `instance` label.

- Keep system-table readings and Prometheus readings separate: they describe the same server work. Do not sum the two sources.

## Compatibility

Set `integrations.installed.clickhouse.compatibility` to the oldest ClickHouse
release, in `major.minor` format (such as `"26.6"`), whose features the
deployment's frames, views, and resources may use. `noemata publish` records
the value in each revision. `noemata config` and `noemata init` detect the
oldest release of an external ClickHouse and ask before replacing a different
recorded value. When ClickHouse rejects the cluster query, the wizard reads
the connected server instead. If neither query returns a version, the wizard
leaves the setting unchanged. For ClickHouse Cloud, use the oldest replica's
release during a rolling upgrade. Read the recorded value with
`{ "@expr/from_settings": { "filter": { "keys": ["integrations.clickhouse.compatibility"] } } }`.
The table has no row when the setting is unset.

## What it collects

- **Server metrics** via the built-in [Prometheus
  endpoint](https://clickhouse.com/docs/en/operations/server-configuration-parameters/settings#prometheus)
  (`<prometheus>` block in `config.xml`, default `:9363/metrics`),
  scraped through the `prometheus` receiver. Exposes
  `ClickHouseProfileEvents_*`, `ClickHouseMetrics_*` (CurrentMetrics),
  and `ClickHouseAsyncMetrics_*` (AsynchronousMetrics). From ClickHouse
  26.8 the per-CPU-core and per-device async metrics arrive as one metric
  with a key attribute (`ClickHouseAsyncMetrics_BlockReadBytes` with
  `Attributes['device']`) rather than one flat series per key — see
  [DATA.md](./DATA.md) for the attribute keys and the
  `asynchronous_metrics_key_values_mode` escape hatch.
- **Server-wide error counters** via the `sqlquery` receiver against
  `system.errors`, emitted as logs (one record per non-zero error code,
  with the last exception message attached).

The **frame pack** doesn't depend on either of those pipelines: it reads
the `system.*` tables directly through Noemata's existing ClickHouse
connection — four base views (`views/queries`, `views/server`,
`views/storage`, `views/replication`) over `query_log`, `processes`,
`metric_log`, `asynchronous_metric_log`, `error_log`, `warnings`,
`errors`, `parts`, `part_log`, `merges`, `mutations`, `disks`, `tables`,
`columns`, and `replicas`. The metrics pipeline records managed ClickHouse and explicitly assigned external
targets. The error-log pipeline applies only to a separate monitored instance.

The dashboard is structured around **operator workflow** rather than data
source — one hub whose six sections are routes of their own (shared time
picker, `@clickhouse/<section>` deep links, per-section bodies in
`frames/tabs/*.templates.json`) plus two parameterized drill-down frames:

| Section / route                         | Use it when                                     | Key panels                                                                                                                                               |
| --------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview                                | First glance / triage                           | KPI strip with previous-period baselines, queries by kind, SELECT latency, ingest rate, failed queries, live `system.processes` table, warnings.         |
| Queries                                 | "Queries are slow / who's eating the server"    | Switchable breakdown (kind / user / database / client) across volume, wall-time, share, and a table; top shapes by total time; slowest executions.       |
| Ingestion                               | "INSERTs are slow / throttled"                  | Rows⇄bytes written to parts by table, INSERT latency, batching quality (avg rows/part), Delayed/RejectedInserts, async-insert buffering, per-table feed. |
| Storage                                 | "Disk is filling up / merges aren't keeping up" | Treemap + largest tables (user/all-tables scope switch), **parts per partition**, merge throughput & reasons (TTL vs regular), mutations, disks.         |
| Server                                  | Host health / replication                       | CPU / memory / disk I/O / connections, replication matrix + Keeper counters from `metric_log`, `system.warnings`.                                        |
| Errors                                  | Post-incident review                            | `error_log` timeline by error name, failed queries with full SQL drawers, top exception codes, `system.errors` cumulative counters.                      |
| `@clickhouse/queries/{QueryHash}`       | One query shape                                 | Latency history, executions, the SQL, and a per-run **execution waterfall** from `opentelemetry_span_log`.                                               |
| `@clickhouse/tables/{Database}/{Table}` | One table                                       | Size/parts/compression, partitions, per-column footprint, write & merge history, pending mutations.                                                      |

The pack deliberately avoids `system.zookeeper_connection` (absent on
Keeper-less servers); Keeper health comes from `metric_log` counters that
exist everywhere.

Full schema with column-by-column citation: [DATA.md](./DATA.md); view
scalars, query recipes, and verified semantics:
[frames/README.md](./frames/README.md).

## Query traces (distributed tracing)

ClickHouse runs spans for its _own_ query execution — query planning,
distributed sub-queries, storage reads, mark loading — and records them
into
[`system.opentelemetry_span_log`](https://clickhouse.com/docs/operations/opentelemetry).
It ships **no OTLP exporter**, so those spans never leave that table on
their own. Two independent mechanisms get them into Noemata's traces.

**1. Correlation — a shared `TraceId`.** ClickHouse continues an existing
trace when a request carries a W3C
[`traceparent`](https://www.w3.org/TR/trace-context/) header. Noemata's
ClickHouse client injects one on every database query (reflecting the
active span), so each ClickHouse-side trace shares the **same `TraceId`**
as the Noemata request that issued the query, with the calling span as
its parent. `opentelemetry_start_trace_probability` is left at its
default `0`: ClickHouse only traces queries that arrive _with_ a
`traceparent` (i.e. Noemata-originated ones), which keeps `span_log`
volume bound to real traffic. Trace context also propagates to remote
servers, so a sharded/replicated cluster yields one trace across nodes.

**2. The bridge — a server-side materialized view.** Because there's no
exporter, a materialized view normalizes `span_log` into the OTLP
`otel_traces` schema (`lower(hex(trace_id))` → `TraceId`, µs → ns
`Duration`, the `kind`/`status_code` enums → the standard strings,
`attribute` → `SpanAttributes`) and writes the spans **into `otel_traces`
itself** — the same table the OpenTelemetry collector and frame pack
already use. The MV runs **server-side** (a `<startup_scripts>` config
overlay); **Noemata issues no DDL**. With it in place, ClickHouse shows
up as a `clickhouse` service in the OpenTelemetry pack. Its query span tree
through the pipeline executors appears in the
`@opentelemetry/traces/{TraceId}` waterfall and ClickHouse appears in the
service map without frame changes. The OpenTelemetry pack reads `otel_traces`;
this pack reads `span_log`.

### Installing the bridge

`opentelemetry_span_log` is **enabled by default**, so correlation works
out of the box on a stock self-hosted ClickHouse — the monitoring user
just needs `SELECT` on it. Confirm with
`SELECT count() FROM system.opentelemetry_span_log`.

The materialized view itself is **not yet installed automatically** on a
Noemata-managed (`noemata compose up`) server — that needs a generalized way for
an integration to contribute server config (TODO; see the
`IntegrationContribution` note in
[`integration.ts`](../../integration.ts)). For now it ships in the demo
deploy manifest: copy the `<startup_scripts>` block from
[`packages/demo/k8s/base/clickhouse.yaml`](../../demo/k8s/base/clickhouse.yaml)
into a `config.d` overlay on whatever ClickHouse the collector writes
`otel_traces` to. ClickHouse Cloud can't add server config, so it falls
back to correlation-only (`otel_traces` carries app spans, not ClickHouse
internals).

Expect it to take **two server starts** on a fresh stack. Startup scripts
run while ClickHouse boots, and the block's `<condition>` skips the MV
until `otel_traces` exists. The table is created after ClickHouse is up:
by the deployment's first publication when the owner in `collect.schema` is
`noemata`, and by the collector's exporter when it is `collector`. With
`throw_on_error` false the first boot skips silently and does not retry,
so the MV lands on the next restart. Verify with
`SELECT count() FROM system.tables WHERE name = 'span_log_to_otel_traces'`.

Three things to know about that MV:

- It filters per-part and per-thread spans from `otel_traces`:
  `MergeTreeMarksLoader::loadMarks`, `MergeTreeSource(…)`, `MergeTreeIndex`,
  and the `Formatter`, `Collector` and `ThreadPoolRead` thread spans. In a
  10-minute demo sample, these spans made up 82.9% of `span_log` rows. In that
  sample, no kept span had a filtered span as its parent. `span_log` retains
  every span, so this pack's execution waterfall still shows the filtered spans.

- The `SELECT` is a subset; ClickHouse 24.x+ matches `MV … TO target` by
  column **name**, so unmapped `otel_traces` columns default — tolerant
  of additive schema changes. The `<condition>` defers creation until
  `otel_traces` exists, so it never pre-creates a
  mismatched schema. (On older ClickHouse, which matched positionally,
  generate the full ordered column list from `DESCRIBE otel_traces`.)
- ClickHouse spans are then duplicated (`span_log` + `otel_traces`) —
  modest under honor-incoming sampling, and the price of the decoupling.

## Prerequisites

- Managed ClickHouse enables the Prometheus endpoint through `compose up`.
  For an external server assigned to this collector, enable it in `config.xml`:

  ```xml
  <prometheus>
    <endpoint>/metrics</endpoint>
    <port>9363</port>
    <metrics>true</metrics>
    <events>true</events>
    <asynchronous_metrics>true</asynchronous_metrics>
  </prometheus>
  ```

- A user that can `SELECT` from the `system` database (the built-in
  `readonly` profile is sufficient). The frame pack reuses Noemata's
  configured ClickHouse credentials.
- For the `sqlquery/clickhouse` receiver: `CLICKHOUSE_USERNAME` and
  `CLICKHOUSE_PASSWORD` set in the collector's environment.

## Sample OTel config

Contributed when both signals are reachable:

```yaml
receivers:
  prometheus/clickhouse:
    config:
      scrape_configs:
        - job_name: clickhouse
          scrape_interval: 30s
          metrics_path: /metrics
          static_configs:
            - targets: ['localhost:9363']

  sqlquery/clickhouse:
    driver: clickhouse
    datasource: clickhouse://${env:CLICKHOUSE_USERNAME}:${env:CLICKHOUSE_PASSWORD}@localhost:9000?dial_timeout=2s
    collection_interval: 60s
    queries:
      - sql: |
          SELECT code, name, value, last_error_time, last_error_message
          FROM system.errors
          WHERE value > 0
        logs:
          - body_column: last_error_message
            attribute_columns: [code, name, value, last_error_time]

service:
  pipelines:
    metrics:
      receivers: [prometheus/clickhouse]
    logs:
      receivers: [sqlquery/clickhouse]
```

Without a managed or explicitly configured metrics endpoint, the Prometheus
receiver is omitted. When ClickHouse is the project database, `sqlquery` is
omitted because the views read `system.errors` directly.
