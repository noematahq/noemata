# Host Metrics — data schema

**Provenance**

- **Sample (in-repo)**: [`samples/hostmetrics.jsonl`](./samples/hostmetrics.jsonl)
- **Captured by**: [`hostmetrics_integration.integration.test.ts`](./hostmetrics_integration.integration.test.ts)
- **Upstream receiver**: [`hostmetricsreceiver`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/hostmetricsreceiver)
- **Semantic conventions**: [system metrics](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/system/system-metrics.md),
  [process metrics](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/system/process-metrics.md)

Every metric listed below exists in the committed sample. The E2E fails if
the live collector stops emitting any of them.

## CPU scraper (`cpu`)

| Metric            | Unit | Kind | Source                                                                                                                                        |
| ----------------- | ---- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `system.cpu.time` | s    | sum  | sample + [upstream docs](https://github.com/open-telemetry/semantic-conventions/blob/main/docs/system/system-metrics.md#metric-systemcputime) |

## Load scraper (`load`)

| Metric                        | Unit        | Kind  | Source |
| ----------------------------- | ----------- | ----- | ------ |
| `system.cpu.load_average.1m`  | {processes} | gauge | sample |
| `system.cpu.load_average.5m`  | {processes} | gauge | sample |
| `system.cpu.load_average.15m` | {processes} | gauge | sample |

## Memory scraper (`memory`)

| Metric                | Unit | Kind | Source |
| --------------------- | ---- | ---- | ------ |
| `system.memory.usage` | By   | sum  | sample |

## Disk scraper (`disk`)

| Metric                           | Unit         | Kind | Source |
| -------------------------------- | ------------ | ---- | ------ |
| `system.disk.io`                 | By           | sum  | sample |
| `system.disk.operations`         | {operations} | sum  | sample |
| `system.disk.operation_time`     | s            | sum  | sample |
| `system.disk.io_time`            | s            | sum  | sample |
| `system.disk.merged`             | {operations} | sum  | sample |
| `system.disk.pending_operations` | {operations} | sum  | sample |
| `system.disk.weighted_io_time`   | s            | sum  | sample |

## Filesystem scraper (`filesystem`)

| Metric                           | Unit     | Kind | Source |
| -------------------------------- | -------- | ---- | ------ |
| `system.filesystem.usage`        | By       | sum  | sample |
| `system.filesystem.inodes.usage` | {inodes} | sum  | sample |

Both are emitted per mount point, with pseudo-filesystem types excluded at
collection (`exclude_fs_types`, 26 entries). On darwin that drops `autofs`
(`/System/Volumes/Data/home`) and `devfs` (`/dev`); on Linux it drops the
container and kernel mounts `include_virtual_filesystems: false` leaves in.

## Network scraper (`network`)

| Metric                       | Unit          | Kind | Source |
| ---------------------------- | ------------- | ---- | ------ |
| `system.network.io`          | By            | sum  | sample |
| `system.network.packets`     | {packets}     | sum  | sample |
| `system.network.dropped`     | {packets}     | sum  | sample |
| `system.network.errors`      | {errors}      | sum  | sample |
| `system.network.connections` | {connections} | sum  | sample |

## Paging scraper (`paging`)

| Metric                     | Unit         | Kind | Source |
| -------------------------- | ------------ | ---- | ------ |
| `system.paging.usage`      | By           | sum  | sample |
| `system.paging.faults`     | {faults}     | sum  | sample |
| `system.paging.operations` | {operations} | sum  | sample |

## Processes scraper (`processes`)

| Metric                     | Unit        | Kind | Source |
| -------------------------- | ----------- | ---- | ------ |
| `system.processes.count`   | {processes} | sum  | sample |
| `system.processes.created` | {processes} | sum  | sample |

## System scraper (`system`)

| Metric          | Unit | Kind  | Source |
| --------------- | ---- | ----- | ------ |
| `system.uptime` | s    | gauge | sample |

## Process scraper (`process`)

| Metric                          | Unit    | Kind | Source                                       |
| ------------------------------- | ------- | ---- | -------------------------------------------- |
| `process.cpu.time`              | s       | sum  | sample                                       |
| `process.memory.usage`          | By      | sum  | sample                                       |
| `process.memory.virtual`        | By      | sum  | sample                                       |
| `process.disk.io`               | By      | sum  | sample                                       |
| `process.open_file_descriptors` | {count} | sum  | sample (opt-in upstream; enabled by noemata) |
| `process.threads`               | {count} | sum  | sample (opt-in upstream; enabled by noemata) |

The remaining optional metrics from this scraper (context switches, paging
faults, signals pending) are Linux-only and not enabled by noemata's default
contribution. `process.disk.io` is emitted on Linux but not on macOS (no
per-process I/O counters).

## Verifying coverage

Enumerate the metric names in the committed sample:

```bash
jq -r '.resourceMetrics[].scopeMetrics[].metrics[].name' \
  packages/integrations/hostmetrics/samples/hostmetrics.jsonl \
  | sort -u
```

The test
[`hostmetrics_integration.integration.test.ts`](./hostmetrics_integration.integration.test.ts)
asserts the live collector covers every name in the sample plus at least one
metric per scraper.
