# ClickHouse — engineering notes

## Status

Tier 2. Unit tests cover detect + contribute; there is no E2E harness
yet. The frame pack reads from `system.*` and is exercised whenever
Noemata is pointed at a ClickHouse with active query traffic.

To promote to tier 1: add `docker-compose.yml` + `Dockerfile` +
`otelcol.yaml` + `clickhouse.integration.test.ts` following the shared E2E
contract. The compose harness should:

1. Boot `clickhouse/clickhouse-server:<pinned>` with `<prometheus>`
   enabled in `config.d/`.
2. Run a workload generator (`clickhouse-benchmark` against a seeded
   table) so `system.query_log` and the ProfileEvent deltas have
   non-trivial signal.
3. Boot `otel/opentelemetry-collector-contrib` with the integration's
   contributed config, exporting to `/out/telemetry.jsonl` via the
   file exporter.
4. Assert: `ClickHouseProfileEvents_Query`,
   `ClickHouseMetrics_MemoryTracking`, and one `sqlquery` log record
   with `attribute['name'] = <some ErrorCode>` all appear in the
   capture within the deadline.

## How it works

- `detect()` returns available when **either** `clickhouse-client` is
  on PATH **or** the Prometheus endpoint at `localhost:9363/metrics`
  is reachable. `meta.prometheusReachable` toggles the
  `prometheus/clickhouse` receiver in `contribute()`.
- `contribute()` always emits `sqlquery/clickhouse` for `system.errors`
  (logs pipeline). The `prometheus/clickhouse` receiver is only added
  when the endpoint was reachable at detection time. Both receivers
  are namespaced `<type>/clickhouse` per the contribution rules.
- Credentials for `sqlquery/clickhouse` come from
  `${env:CLICKHOUSE_USERNAME}` / `${env:CLICKHOUSE_PASSWORD}` in the
  collector environment. The Prometheus endpoint requires no auth by
  default.
- The frame pack (`frames/` — five base views under `views/`, a tabbed
  `index.frame.json` whose per-tab bodies live in
  `tabs/*.templates.json`, and two parameterized drill-down frames)
  queries `system.*` directly via Noemata's database; it does not
  depend on the otel pipeline at all. This is the fast path for the
  common case where Noemata itself runs on the ClickHouse you want to
  monitor.

## Running the tests

Unit tests:

```bash
pnpm test:run packages/integrations/clickhouse
```

## Edge cases

- **One collector owns each metrics target.** Managed projects supply their resolved endpoint before startup. External databases require an explicit integration endpoint; localhost discovery must not add a second scraper beside a remote deployment's collector. The demo central collector uses one replica and `Recreate`.
- **`system.query_log` is asynchronous.** The default `flush_interval`
  is 7500 ms; very recent queries may not appear yet. The dashboard
  doesn't sync poll, so this is rarely surprising in practice but
  matters when integration-testing against a freshly started server.
- **The `system.*_log` history tables can be disabled.** `noemata compose up`
  manages the set the pack reads (see `MANAGED_SYSTEM_LOGS` in
  `services/clickhouse/write_config.ts`); a stripped external config
  leaves the corresponding panels empty (`error_log` additionally
  needs ClickHouse ≥ 24.8). We do not detect this — the dashboards
  simply render empty panels.
- **`system.replicas` is empty on non-replicated installs.** The
  replication section on the Server page still renders; the stats are
  just zeros. Don't read that as "broken". `system.zookeeper_connection`
  doesn't even exist without a Keeper config, which is why the pack
  never references it.
- **`sqlquery` driver name.** The `sqlqueryreceiver` ships with the
  `clickhouse-go` driver registered under the name `clickhouse`. If a
  custom otelcol-contrib build strips it, the receiver will fail to
  start with `unknown driver "clickhouse"`. There is no clean
  detection signal for this from the host — surface the error from
  collector logs.
- **Schema drift across ClickHouse versions.** Column names in
  `system.metric_log` (`CurrentMetric_*`, `ProfileEvent_*`) are
  derived from the live metric registry; expect occasional renames
  across major versions. The frame's `with:` clauses reference them
  by name and will silently produce nulls if a column disappears.
  The 26.8 drift is in the asynchronous metrics: the per-core and
  per-device ones collapsed into keyed metrics, so a harness assertion
  on a flat name such as `ClickHouseAsyncMetrics_BlockReadBytes_sda`
  fails on 26.8. The scalar names asserted above are unaffected; see
  [DATA.md](./DATA.md).
- **`system.parts` is large on busy clusters.** The Storage page does
  full-table scans grouped by `(database, table)`. On a cluster with
  hundreds of thousands of parts this is several hundred milliseconds
  per panel. Acceptable for an interactive dashboard; not acceptable
  as a scrape target — that's why the otel contribution does not
  include a `sqlquery` query for `system.parts`.
