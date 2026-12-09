# Docker — data reference

Workflow defaults in this reference apply only when the deployment sets
`workflows.enabled: true` in `noemata.json` (default `false`; setup offers
`true`). Sync instances never schedule. Workflow overlays that you commit can
disable individual rules or configure the site-specific opt-ins.

Recommendation workflows attach `recommend: { title, body, name?, where?, attributes? }`
to a detection, optionally with alert lifecycle settings. Events use
`noemata.detection.<kind>`; recommendation attributes enrich the same event.
Use `emit.log.body` for custom event bodies and `recommend.body` for advice.
Detector `emit` and `alert.emit` independently replace or disable their defaults.
Identity-change properties use `change: { name, of, from, to }`.

Frame pack for the `docker_stats` integration — the **Containers** app: what
every container on this machine is doing, and which one is hot. This document is
the reference for **what data exists and how to query it**; every claim below
was verified against live `docker_stats` data on the shared ClickHouse.

**Provenance**

- **Sample (in-repo)**: [`samples/docker.jsonl`](./samples/docker.jsonl)
- **Captured by**: [`docker.integration.test.ts`](../docker.integration.test.ts),
  which asserts the live collector covers every metric in the sample
- **Upstream receiver**: [`dockerstatsreceiver`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/dockerstatsreceiver)
- **Semantic conventions**: [container metrics](https://opentelemetry.io/docs/specs/semconv/system/container-metrics/)

## Where the data comes from

One source: the collector's **docker_stats receiver**, reading the Docker API
every 30 s. Everything lands in `otel_metrics_sum` and `otel_metrics_gauge`
under `ServiceName = 'docker'` — no logs, no spans. Because it reads the API
rather than the kernel, per-container **network** throughput is available on
every platform, including macOS, where per-process network is not collected at
all (see the `hostmetrics` pack's RESEARCH.md).

Resource attributes on every record: `container.id`, `container.name`,
`container.image.name`, `container.runtime`, `container.hostname`.

- **`container.image.tag` is not emitted** — 0 of 16,050 rows. The tag rides
  inside `container.image.name` (`alpine:3.20`).
- **The `!= ''` guards on these attributes are redundant here** — 0 empty of
  16,050 rows for name, id, image and runtime alike. They are kept because a
  differently-configured daemon is not guaranteed to be as tidy.
- **Container names are 1:1 with ids** within a window, so a name-keyed level
  read is a single series.

## Metric inventory

Noemata enables every metric the receiver ships disabled except
`container.cpu.usage.percpu` (see [below](#what-the-integration-collects)), so
this is the receiver's full catalogue. **Kind** is `sum` or `gauge`; **v2** marks
what a cgroup-v2 host (Docker Desktop, modern Linux) actually emits — verified
live, 25 of the 57 opt-in metrics.

CPU:

| Metric                                            | Unit      | Kind  | v2  | Notes                                                                                                                 |
| ------------------------------------------------- | --------- | ----- | --- | --------------------------------------------------------------------------------------------------------------------- |
| `container.cpu.usage.total`                       | ns        | sum   | ✓   |                                                                                                                       |
| `container.cpu.usage.kernelmode`                  | ns        | sum   | ✓   |                                                                                                                       |
| `container.cpu.usage.usermode`                    | ns        | sum   | ✓   |                                                                                                                       |
| `container.cpu.usage.system`                      | ns        | sum   | ✓   | Host-wide CPU time — the denominator Docker's own `%CPU` uses                                                         |
| `container.cpu.utilization`                       | 1         | gauge | ✓   | **0-100 scale despite the unit** — see below                                                                          |
| `container.cpu.limit`                             | {cpus}    | gauge | ✓   | **Only for a container that declares a limit** (`--cpus` / `--cpu-quota` / `--cpuset-cpus`)                           |
| `container.cpu.shares`                            | {shares}  | gauge | ✓   | Reads `0` on cgroup v2 unless shares are set                                                                          |
| `container.cpu.logical.count`                     | {cpus}    | gauge | ✓   | Cores visible to the container                                                                                        |
| `container.cpu.throttling_data.periods`           | {periods} | sum   | ✓   |                                                                                                                       |
| `container.cpu.throttling_data.throttled_periods` | {periods} | sum   | ✓   | Saturation `usage ÷ limit` cannot give: a container averaging under its quota is still throttled if it bursts past it |
| `container.cpu.throttling_data.throttled_time`    | ns        | sum   | ✓   |                                                                                                                       |
| `container.cpu.usage.percpu`                      | ns        | sum   | —   | **Off by default** — cores × containers per scrape                                                                    |

Memory:

| Metric                                                                             | Unit              | Kind  | v2  | Notes                                         |
| ---------------------------------------------------------------------------------- | ----------------- | ----- | --- | --------------------------------------------- |
| `container.memory.usage.total`                                                     | By                | sum   | ✓   |                                               |
| `container.memory.usage.limit`                                                     | By                | sum   | ✓   | the OOM line on the container page            |
| `container.memory.usage.max`                                                       | By                | sum   | ✓   | Reads `0` — see below                         |
| `container.memory.file`                                                            | By                | sum   | ✓   | page cache                                    |
| `container.memory.percent`                                                         | 1                 | gauge | ✓   | **0-100 scale despite the unit**              |
| `container.memory.fails`                                                           | {fails}           | sum   | ✓   | allocation failures                           |
| `container.memory.{active,inactive}_{anon,file}`                                   | By                | sum   | ✓   |                                               |
| `container.memory.{anon,unevictable}`                                              | By                | sum   | ✓   |                                               |
| `container.memory.{pgfault,pgmajfault}`                                            | {faults}          | sum   | ✓   |                                               |
| `container.memory.{cache,dirty,writeback,mapped_file,rss,rss_huge,pgpgin,pgpgout}` | By / {operations} | sum   | —   | cgroup **v1** spellings                       |
| `container.memory.total_*` (15 metrics)                                            | By                | sum   | —   | cgroup **v1**: the subtree-inclusive variants |
| `container.memory.hierarchical_mem{ory,sw}_limit`                                  | By                | sum   | —   | cgroup **v1**                                 |

Network (attribute `interface`, e.g. `eth0`):

| Metric                                       | Unit      | Kind | v2  |
| -------------------------------------------- | --------- | ---- | --- |
| `container.network.io.usage.{rx,tx}_bytes`   | By        | sum  | ✓   |
| `container.network.io.usage.{rx,tx}_packets` | {packets} | sum  | ✓   |
| `container.network.io.usage.{rx,tx}_dropped` | {packets} | sum  | ✓   |
| `container.network.io.usage.{rx,tx}_errors`  | {packets} | sum  | ✓   |

Lifecycle and processes:

| Metric                 | Unit       | Kind  | v2  | Notes                                       |
| ---------------------- | ---------- | ----- | --- | ------------------------------------------- |
| `container.uptime`     | s          | gauge | ✓   | seconds since start                         |
| `container.restarts`   | {restarts} | sum   | ✓   | lifetime count — `max − min` is "in window" |
| `container.pids.count` | {pids}     | sum   | ✓   |                                             |
| `container.pids.limit` | {pids}     | sum   | ✓   | `-1` when unlimited (cgroup-v2 daemon)      |

Block I/O (attributes `operation`: `read` · `write`, plus `device_major` /
`device_minor`):

| Metric | Unit | Kind | v2 |
| ------------------------------------------------------------------------------------------------------------ | ------ | ---- | --- | ------------------ |
| `container.blockio.io_service_bytes_recursive` | By | sum | ✓ |
| `container.blockio.{io_merged,io_queued,io_service_time,io_serviced,io_time,io_wait_time,sectors}_recursive` | varies | sum | — | cgroup **v1** only |

## What the integration collects

`docker_stats` ships 57 metrics disabled. Noemata enables **56** of them — the
pack ships a complete semantic layer, so the metric a question needs is there
whether or not a shipped panel renders it today. A container-grain metric is one
reading per container per scrape, which is why this is affordable: the whole
`container.*` family measured 9,120 rows/h against 672,909 for the host's
`process.*` family.

One is off by default and one is genuinely absent:

- **`container.cpu.usage.percpu` is opt-in** — the only metric here with a
  multiplier (cores × containers per scrape). Turn it on with
  `integrations.installed.docker.metrics.per_core_cpu: true`.
- **Nothing is left off as redundant.** `container.cpu.utilization` and
  `container.memory.percent` are already on by default upstream, so enabling
  them would be a no-op that reads as a decision.

Two groups can be turned off — `metrics.cgroup_memory` (the raw cgroup memory
accounting) and `metrics.block_io_details` (queue, merge, service-time and
wait-time counters). Both default to `true`.

**Enabling a metric the host's cgroup version doesn't support costs nothing** —
it simply emits no rows — which is what makes one config complete on v1 and v2
alike. Verified on a cgroup-v2 host: 25 of the 57 arrive, and every absent one
is a cgroup-v1 spelling (all 7 `blockio` extras, the 15 `total_*` variants, the
`hierarchical_*` limits, and `cache`/`dirty`/`writeback`/`mapped_file`/`rss`/
`rss_huge`/`pgpgin`/`pgpgout`). On a cgroup-v1 host the split falls the other
way. **Never read an absent metric as zero**; use `…IfOrNull` so it renders `—`.

**Throttling is the one saturation signal that needs no denominator.** Measured
on a `--cpus=0.5` container: 161 of 161 CPU periods throttled, 7.68 s of
throttled time — while `container.cpu.utilization` reported a number that on its
own looks unremarkable.

**Both gauges are percentages on a 0-100 scale even though their unit is `1`.**
Verified: `container.memory.percent` matches `usage / limit x 100` at a ratio of
exactly 1.0, and `container.cpu.utilization` matches cores x 100 at 0.84-1.02
for steady containers. The view divides both by 100 so `format: "percent"`
(which takes a fraction) renders correctly — matching `@hostmetrics`'
`CpuBusyShare` / `MemUsedShare`.

## The view

`views/containers.frame.json` is the page-less base view the pages query. Build
your own container dashboards on it with
`"imports": { "docker/views/containers": {} }`. The pack installs at
`@frames/docker/`.

Dimensions: `ContainerName`, `ContainerId` / `ContainerIdShort`, `ImageName`,
`Runtime`, `NetInterface`, `BlockIoOperation`, `BlockDevice`, `LastSeen`.
Measures: `CpuCoresUsed`, `CpuUtilization`, `CpuLimitCores`, `CpuThrottledSecs`,
`CpuThrottledShare`, `MemoryAllocationFailures`, `MemUsedBytes`, `MemLimitBytes`, `MemFileBytes`,
`MemPercent`, `ContainersMemBytes`, `NetworkErrors`, `NetRxRate` / `NetTxRate`,
`BlockReadRate` / `BlockWriteRate`, `PidsUsed` / `PidsLimit`, `Restarts`,
`UptimeSeconds`, `ContainersSeen`, plus the generic `CounterDelta` /
`CounterRate` / `LevelLatest` / `LevelAvg` pair.

**A scalar names one reading, not a metric.** Collecting the whole catalogue does
not mean naming all of it: a metric whose reading is obvious stays a
`MetricName = '…'` predicate over the generic readings above, and gets promoted
when a reading repeats across surfaces. What is promoted eagerly is a reading
whose **shape** is a trap, because there an unnamed metric doesn't just cost
typing, it produces a wrong number:

| Scalar                     | Trap it closes                                                                                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CpuThrottledSecs`         | `throttled_time` is a cumulative counter in **nanoseconds** — a level read, or a missing `/ 1e9`, is off by nine orders of magnitude                         |
| `CpuThrottledShare`        | a ratio of two counters: both need a per-series delta before dividing, never `max ÷ max`                                                                     |
| `Restarts`                 | cumulative — `max` is the container's lifetime count, the delta is "in this window"                                                                          |
| `NetworkErrors`            | cumulative RX/TX errors summed after per-series increases; keeps interfaces and container IDs separate, credits reset epochs and counters born in the window |
| `MemoryAllocationFailures` | cumulative allocation failures counted per container ID and accumulation epoch; does not interpret different lifetime totals or resets as new failures       |
| `PidsUsed` / `PidsLimit`   | cumulative **non-monotonic** sums, so they are `level`s (`argMax`); a `max − min` counter read of a level reports change as though it were a quantity        |
| `UptimeSeconds`            | a gauge in seconds while every neighbouring duration here is nanoseconds                                                                                     |

`container.memory.usage.max` is deliberately unnamed: it reads **`0` for every
container** here, and a named scalar would advertise a value that is not there.
The kernel has the number — `memory.peak` in the container's cgroup reads
5,922,816 on this host (kernel 6.12, cgroup v2) — but **Docker's stats API omits
`max_usage` entirely** on cgroup v2: the response's `memory_stats` carries only
`limit`, `stats` and `usage`, so the receiver records the Go zero value. Verified
against the daemon socket directly, and across 6 of 6 containers in a capture.
Whether a cgroup-v1 daemon populates it has not been measured here.

### Rates and levels

`NetworkErrors` and `MemoryAllocationFailures` use cumulative-counter measures: per-sample increases are
summed by series and accumulation epoch, including epochs born inside the window.
The other counter scalars use per-series `max - min`, which does not handle
resets or increases across bucket boundaries. Their rates divide by
`SampleSpanSeconds`, the observed span between the first and last sample in the
group. At a
5-minute grain with 30 s scrapes the observed span is 270 s against a 300 s
grain, so grain-division reads every rate ~10% low in steady state and 60-70%
low in the partial buckets at each window edge.

**Docker scrapes every container in one collection cycle**, so all containers
share a `TimeUnix` per cycle (verified: every timestamp in the window carries
the full in-scope container set). That makes the timestamp-snapshot idiom valid
for a level total — `ContainersMemBytes` sums each scrape by timestamp and takes
the latest. Summing per-container window peaks instead mixes non-simultaneous
maxima: during a churn bucket that reported **12.11 GiB against an actual
2.99 GiB**, a 4.06x over-count. The same rule applies one level down: a
by-image memory total must sum the group's containers at the latest aligned
scrape, not read one container's level — for a 2-container image that read
158.98 MiB against an actual 494.05 MiB.

## Dashboards in this pack

Container charts and detail KPIs read `CpuCoresUsed`, `MemUsedBytes`, `MemLimitBytes`, `NetRxRate`, and `NetTxRate` directly. Switchable breakdowns retain `Dim` and `Value` for their shared chart inputs.

| Route                               | What it answers                                                                                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docker`                            | The Containers hub: KPI strip with sparklines, CPU / memory / network stacked by container, and a containers table with block-I/O rates and last-seen aging       |
| `docker/containers/{ContainerName}` | One container: image / id / runtime, CPU cores against its CPU limit, memory against the container's limit (the OOM line) with file cache, network, and block I/O |

The hub's CPU, memory and network panels carry a URL-persisted breakdown control
(none / by image / by container / by interface / by direction / by device / by
operation).

## Detection rules (`detectors.workflows.json`)

`detectors.workflows.json` defines each rule with an inline `execute`. The `Default` column records whether each workflow runs after installation and what it records. Rules marked `off · site` stay disabled because their result depends on the deployment; enable them in an overlay. A `detectors.workflows.overrides.json` overlay can change `enabled` and `schedule`. It can change template parameters or replace inline `execute` logic.

Every rule groups by `ContainerName`. Each record carries the container page as `noemata.frame_id`, which the runtime infers from that group column.

| Rule                          | Default        | Kind           | Variant    | Behavior                                                                                                                                                                           |
| ----------------------------- | -------------- | -------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `container_restarting`        | on · fault     | fault          | threshold  | in-window restart delta > 0, sustained two runs — a loop, not one event                                                                                                            |
| `container_memory_near_limit` | on · fault     | fault          | threshold  | `MemPercent` > 90%; resolves under 80%                                                                                                                                             |
| `container_cpu_throttled`     | on · fault     | fault          | threshold  | > 25% of CFS periods throttled for three runs — the reference capture showed a `--cpus=0.5` container throttled 161 of 161 periods while its utilization gauge looked unremarkable |
| `container_oom`               | on · fault     | fault          | threshold  | the allocation-failure counter increased in the occurrence                                                                                                                         |
| `container_pids_near_limit`   | on · fault     | fault          | threshold  | process count exceeds 90% of a positive PID limit; resolves below 80%                                                                                                              |
| `container_network_errors`    | on · fault     | fault          | threshold  | receive or transmit errors increased for three runs                                                                                                                                |
| `new_container`               | on · change    | change         | appears    | a container name never seen in 14 days — deploy/drift marker as records                                                                                                            |
| `container_memory_trend`      | on · fault     | fault          | threshold  | memory grows in both halves of the last 72h by ≥ 0.1%/h (critical ≥ 0.5%/h) for two hourly runs at ≥ 128 MiB; resolves below 0.05%/h                                               |
| `container_gone`              | on · change    | change         | disappears | a container name is absent for three runs; forgotten after 7 days                                                                                                                  |
| `image_changed`               | on · change    | change         | appears    | a container and image pair never seen in 14 days raises a one-shot info alert, including for a new container; records `change.of: image`                                           |
| `container_no_memory_limit`   | off · site     | recommendation | threshold  | at least two containers share the largest reported limit; verify against daemon memory before setting `--memory`                                                                   |
| `container_cpu_limit_low`     | on · recommend | recommendation | threshold  | at least two distinct CPU sample timestamps; over 25% of periods are throttled while mean CPU stays below half the declared limit; action: raise `--cpus`                          |
| `container_pids_unlimited`    | off · site     | recommendation | threshold  | PID limit is non-positive (`-1` on the live cgroup-v2 daemon); action: set `--pids-limit`                                                                                          |

`container_network_errors` replay `348b380f-0fcd-4cb8-82e1-08f5ab2afc10`
evaluated all 288 five-minute occurrences for September 7 with zero failures
and an exact p95 of 5144ms, below the 30000ms cadence budget. All 288 run
records were persisted in `noemata_wt_noemata20`.

`container_oom` replay `e43c6091-7610-4dfd-92c2-54e9bd1fe076` evaluated all
288 five-minute occurrences for September 7 with zero failures and an exact
p95 of 6006ms, below the 30000ms cadence budget. All 288 unique run records
were persisted in `noemata_wt_noemata20`. Counter resets, new series, and
independent container identities are covered by integration tests.

`container_cpu_limit_low` replay `661e3a59-4f9b-476c-b0eb-3e8c97a8abe3`
completed its September 7 daily occurrence with zero failures and a persisted
p95 of 2487ms. This is one sample: CPU usage and throttling counters were
present throughout the source window, but no declared CPU-limit samples were
available, so the recommendation stayed silent.

Transitions carry the [detection record convention](/docs/reference/alert-events)
with `subject.type` = `container`.

## Known limits (read before trusting a number)

- **Unlimited memory is a candidate check.** The daemon's total memory is not collected. Equal container limits do not prove unlimited memory, so `container_no_memory_limit` stays disabled. On Docker Desktop, the resource's `host.name` identifies macOS while container limits apply inside the Linux VM; hostmetrics cannot supply the denominator.
- **One Docker daemon.** The pack scopes to `ServiceName = 'docker'` and shows
  the containers on the machine running the collector.
- **Collection requires a running Docker daemon when Noemata writes the
  collector configuration.** The collector configuration omits the
  `docker_stats/docker` receiver and its pipeline when
  no daemon accepts connections on the Docker socket. Start Docker and run
  `noemata compose up` again to collect Docker metrics.
- **Retention is 7 days**, so "all time" means the retention window.
- **"Last seen" ages against the window, not the wall clock.** `SeenTone` is
  relative to `_time_end`, so selecting a historical window does not mark every
  container stale.
- **The by-container and by-image charts stack one area per container.**
  Per-series gaps make stacked areas bridge missing rows, which is why
  `@block/crosshair top_n: 8` bounds them; container cardinality is far lower
  than PID cardinality, so this is a chart-design trade-off rather than a
  correctness defect.
- **Block I/O is per device**, keyed `device_major:device_minor` — there is no
  device name to render.

## Samples

`samples/docker.jsonl` is a reviewed snapshot captured by the integration's E2E
test running against three workload containers (CPU-bound, memory-bound,
network-bound). Updating it is a deliberate change — copy a fresh capture into
place after validating the new metric names locally. To list what a capture
covers:

```bash
jq -r '.resourceMetrics[].scopeMetrics[].metrics[].name' \
  packages/integration-docker/frames/samples/docker.jsonl \
  | sort -u
```
