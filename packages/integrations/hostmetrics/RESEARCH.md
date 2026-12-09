# Host Metrics — research

Research for the OpenTelemetry Collector's `hostmetrics` receiver. Primary reference: [`receiver/hostmetricsreceiver`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/hostmetricsreceiver) (main branch, snapshot 2026-04-19). The receiver is **metrics only** — no logs, no traces.

The receiver ships in `otelcol-contrib` (and `core` / `k8s` distributions) and scrapes host-level telemetry via [gopsutil/v4](https://github.com/shirou/gopsutil). Each scraper has its own `metadata.yaml` under `internal/scraper/*` — those are authoritative for schema and platform support.

## Detection surface

"Detection" for hostmetrics is really **capability-gating**: the receiver is always technically available when otelcol-contrib is installed, but each scraper is valid only on a subset of OSes. The detection layer must not offer a scraper that cannot produce data on the current host.

### Per-scraper platform matrix

Cited from `metadata.yaml` and build tags in `internal/scraper/*/*.go`:

| Scraper      | Linux | macOS                            | Windows         | Notes                                                                    |
| ------------ | ----- | -------------------------------- | --------------- | ------------------------------------------------------------------------ |
| `cpu`        | yes   | yes                              | yes             | `interrupt`, `softirq`, `steal`, `wait`, `nice` states only on Linux/BSD |
| `disk`       | yes   | **yes, but cgo-gated on darwin** | yes             | Prebuilt darwin binaries are non-cgo — disk counters return zero         |
| `filesystem` | yes   | yes                              | yes             | unrestricted                                                             |
| `load`       | yes   | yes                              | yes (synthetic) | macOS uses `getloadavg(3)`; Windows is calculated, not kernel-provided   |
| `memory`     | yes   | yes                              | yes             | Linux-specific `system.linux.memory.*` only on Linux                     |
| `network`    | yes   | yes                              | yes             | `conntrack.*` Linux-only                                                 |
| `nfs`        | yes   | **no**                           | **no**          | Linux-only (reads `/proc/net/rpc/`)                                      |
| `paging`     | yes   | yes                              | yes             | Semantics diverge (see gotchas)                                          |
| `processes`  | yes   | yes                              | **no**          | Count-only scraper                                                       |
| `process`    | yes   | yes                              | yes             | Per-process scraper (heavy)                                              |
| `system`     | yes   | yes                              | yes             | Just uptime                                                              |

**Rule for the detector**: build a static table keyed by `process.platform`. Never offer `nfs` off-Linux. Never offer `processes` on Windows. Don't probe for scraper availability dynamically — the matrix is stable enough to hardcode per collector version.

### Linux `/proc` + `/sys` access

Gopsutil reads `/proc/stat`, `/proc/meminfo`, `/proc/diskstats`, `/proc/net/dev`, `/proc/net/tcp`, `/proc/<pid>/...`, and `/sys/fs/cgroup/...`. Most of this is world-readable for a non-root user. Exceptions:

- `/proc/<pid>/exe` symlink: readable only by the process owner or with `CAP_SYS_PTRACE` / `CAP_DAC_READ_SEARCH`.
- `/proc/<pid>/io`: same restriction.
- `/proc/<pid>/status` uid lookups via `/etc/passwd` fail silently for container-ephemeral UIDs.
- `conntrack.count` / `conntrack.max` require the `nf_conntrack` module loaded — don't enable by default.

Relevant upstream issue: [#20435](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/20435). Workarounds: `setcap cap_sys_ptrace,cap_dac_read_search+ep otelcol-contrib` or set the `mute_process_{exe,io,user}_error` flags on the `process` scraper.

### macOS quirks

- **`disk` scraper**: gopsutil's `iostat_darwin.c` uses IOKit via cgo. Prebuilt `otelcol-contrib` release binaries are **built without cgo on darwin**, so disk I/O counters are zero. Fallback `disk_scraper_others_fallback.go` is selected when cgo is off (see [gopsutil#1196](https://github.com/shirou/gopsutil/issues/1196)). Homebrew's `otelcol-contrib` formula IS cgo-enabled — if detection finds the Homebrew version, disk works. Warn in the UI when offering `disk` on darwin with a non-cgo binary.
- **`memory`**: `buffered`, `slab_reclaimable`, `slab_unreclaimable`, `system.linux.memory.*` (hugepages, dirty, shared, available) are Linux-only. Darwin reports `active`/`inactive`/`wired`/`free` mapped onto `used`/`free`/`cached`/`inactive`.
- **`load`**: all three averages come from `getloadavg(3)` in one syscall.
- **`paging`**: reports `/private/var/vm/swapfile*` via `sysctl vm.swapusage`. APFS transparent compression is NOT swap and NOT reflected here.
- **`processes`**: `system.processes.created` is Linux/OpenBSD only.
- **`process`**: `process.open_file_descriptors`, `process.paging.faults`, `process.context_switches`, `process.signals_pending`, `process.cgroup` are Linux-only. `process.handles` is Windows-only.

### `process` scraper privilege matrix

- **Linux, non-root**: metrics for the user's own processes work. Others produce `permission denied` unless capabilities granted.
- **Linux, root**: everything works except UIDs from ephemeral container users.
- **macOS, non-root**: other users' processes return `operation not permitted`. No `cap_sys_ptrace` equivalent short of `sudo` + Full Disk Access. Default to owner-only on macOS.
- **Windows**: must run as Administrator for cross-user visibility.

### Container-environment pattern (`root_path` + `/hostfs`)

When the collector runs inside a container, bind-mount the host filesystem and tell the scraper to prefix reads:

```yaml
receivers:
  hostmetrics:
    root_path: /hostfs
    scrapers: { cpu: {}, memory: {} }
```

Required docker flags: `-v /:/hostfs:ro,rslave`, `--pid=host`, `--network=host` (for `network.connections`), and usually privileged / `CAP_SYS_PTRACE,CAP_DAC_READ_SEARCH`. `root_path` is **Linux-only** — silently ignored on macOS/Windows. Historical bugs: [#24777](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/24777) (process ignored root_path), [#35990](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/35990) (filesystem ignored root_path) — both fixed on main. Pin a minimum collector version.

## Emitted data schema

Sources: `internal/scraper/<name>/metadata.yaml`. All metrics are `development` stability; component is `beta`.

### `cpu` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/cpuscraper/metadata.yaml))

| Metric                      | Type                  | Unit  | Attrs                                                               | Default | OS                  |
| --------------------------- | --------------------- | ----- | ------------------------------------------------------------------- | ------- | ------------------- |
| `system.cpu.time`           | Sum double monotonic  | s     | `cpu`, `state={idle,interrupt,nice,softirq,steal,system,user,wait}` | yes     | state subset per OS |
| `system.cpu.utilization`    | Gauge double          | 1     | `cpu`, `state`                                                      | no      |                     |
| `system.cpu.frequency`      | Gauge double          | Hz    | `cpu`                                                               | no      |                     |
| `system.cpu.logical.count`  | Sum int non-monotonic | {cpu} | —                                                                   | no      |                     |
| `system.cpu.physical.count` | Sum int non-monotonic | {cpu} | —                                                                   | no      |                     |

### `disk` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/diskscraper/metadata.yaml))

| Metric                           | Type                  | Unit         | Attrs                              | Default | OS                     |
| -------------------------------- | --------------------- | ------------ | ---------------------------------- | ------- | ---------------------- |
| `system.disk.io`                 | Sum int monotonic     | By           | `device`, `direction={read,write}` | yes     | all (darwin needs cgo) |
| `system.disk.operations`         | Sum int monotonic     | {operations} | `device`, `direction`              | yes     | all                    |
| `system.disk.io_time`            | Sum double monotonic  | s            | `device`                           | yes     | Linux/BSD              |
| `system.disk.operation_time`     | Sum double monotonic  | s            | `device`, `direction`              | yes     | Linux/BSD              |
| `system.disk.weighted_io_time`   | Sum double monotonic  | s            | `device`                           | yes     | Linux only             |
| `system.disk.merged`             | Sum int monotonic     | {operations} | `device`, `direction`              | yes     | Linux only             |
| `system.disk.pending_operations` | Sum int non-monotonic | {operations} | `device`                           | yes     | Linux/Windows          |

### `filesystem` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/filesystemscraper/metadata.yaml))

| Metric                           | Type                  | Unit     | Attrs                                                                | Default |
| -------------------------------- | --------------------- | -------- | -------------------------------------------------------------------- | ------- |
| `system.filesystem.usage`        | Sum int non-monotonic | By       | `device`, `mode`, `mountpoint`, `type`, `state={free,reserved,used}` | yes     |
| `system.filesystem.inodes.usage` | Sum int non-monotonic | {inodes} | same + `state`                                                       | yes     |
| `system.filesystem.utilization`  | Gauge double          | 1        | `device`, `mode`, `mountpoint`, `type`                               | no      |

### `load` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/loadscraper/metadata.yaml))

| Metric                        | Type         | Unit     | Default |
| ----------------------------- | ------------ | -------- | ------- |
| `system.cpu.load_average.1m`  | Gauge double | {thread} | yes     |
| `system.cpu.load_average.5m`  | Gauge double | {thread} | yes     |
| `system.cpu.load_average.15m` | Gauge double | {thread} | yes     |

### `memory` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/memoryscraper/metadata.yaml))

| Metric                                        | Type                  | Unit      | Attrs                                                                            | Default | OS                  |
| --------------------------------------------- | --------------------- | --------- | -------------------------------------------------------------------------------- | ------- | ------------------- |
| `system.memory.usage`                         | Sum int non-monotonic | By        | `state={buffered,cached,inactive,free,slab_reclaimable,slab_unreclaimable,used}` | yes     | state subset per OS |
| `system.memory.utilization`                   | Gauge double          | 1         | `state`                                                                          | no      |                     |
| `system.memory.limit`                         | Sum int non-monotonic | By        | —                                                                                | no      |                     |
| `system.memory.page_size`                     | Gauge int             | By        | —                                                                                | no      |                     |
| `system.linux.memory.available`               | Sum int non-monotonic | By        | —                                                                                | no      | Linux only          |
| `system.linux.memory.dirty`                   | Sum int non-monotonic | By        | —                                                                                | no      | Linux only          |
| `system.memory.linux.hugepages.*` (6 metrics) | mixed                 | page/By/1 | `hugepages.state`                                                                | no      | Linux only          |
| `system.memory.linux.shared`                  | Sum int non-monotonic | By        | —                                                                                | no      | Linux only          |

### `network` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/networkscraper/metadata.yaml))

| Metric                           | Type                  | Unit          | Attrs                                    | Default | OS              |
| -------------------------------- | --------------------- | ------------- | ---------------------------------------- | ------- | --------------- |
| `system.network.io`              | Sum int monotonic     | By            | `device`, `direction={receive,transmit}` | yes     | all             |
| `system.network.packets`         | Sum int monotonic     | {packets}     | same                                     | yes     | all             |
| `system.network.errors`          | Sum int monotonic     | {errors}      | same                                     | yes     | all             |
| `system.network.dropped`         | Sum int monotonic     | {packets}     | same                                     | yes     | all             |
| `system.network.connections`     | Sum int non-monotonic | {connections} | `protocol=tcp`, `state`                  | yes     | all (expensive) |
| `system.network.conntrack.count` | Sum int non-monotonic | {entries}     | —                                        | no      | Linux only      |
| `system.network.conntrack.max`   | Sum int non-monotonic | {entries}     | —                                        | no      | Linux only      |

### `paging` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/pagingscraper/metadata.yaml))

| Metric                      | Type                  | Unit         | Attrs                                                | Default |
| --------------------------- | --------------------- | ------------ | ---------------------------------------------------- | ------- |
| `system.paging.usage`       | Sum int non-monotonic | By           | `device`, `state={cached,free,used}`                 | yes     |
| `system.paging.utilization` | Gauge double          | 1            | `device`, `state`                                    | no      |
| `system.paging.operations`  | Sum int monotonic     | {operations} | `direction={page_in,page_out}`, `type={major,minor}` | yes     |
| `system.paging.faults`      | Sum int monotonic     | {faults}     | `type={major,minor}`                                 | yes     |

### `processes` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/processesscraper/metadata.yaml))

| Metric                     | Type                  | Unit        | Attrs    | Default | OS                          |
| -------------------------- | --------------------- | ----------- | -------- | ------- | --------------------------- |
| `system.processes.count`   | Sum int non-monotonic | {processes} | `status` | yes     | Linux/macOS/FreeBSD/OpenBSD |
| `system.processes.created` | Sum int monotonic     | {processes} | —        | yes     | Linux/OpenBSD only          |

### `process` ([metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/internal/scraper/processscraper/metadata.yaml))

See [process/RESEARCH.md](../process/RESEARCH.md) for full per-process metric list. Summary: CPU time, memory (usage/virtual/utilization), disk IO, threads, uptime, open fd (Linux/macOS), context switches (Linux), paging faults (Linux), signals pending (Linux), handles (Windows).

### `nfs` (Linux only)

16 metrics covering kernel NFS client+server counters. Sourced from `/proc/net/rpc/{nfs,nfsd}`. Attributes include `network.transport`, `nfs.operation.name`, `onc_rpc.version`. Off by default in our detection since it's Linux-only and not useful on most developer hosts.

### `system`

| Metric          | Type         | Unit | Default |
| --------------- | ------------ | ---- | ------- |
| `system.uptime` | Gauge double | s    | yes     |

## Log and trace emission

- **Traces**: none.
- **Logs**: the receiver emits experimental "entity events" as logs every `metadata_collection_interval` (default 5 min, `development` stability). These describe host identity and are off by default — leave off.

## Docker-compose test setup

See [`docker-compose.yml`](./docker-compose.yml). **Major caveat on macOS**: a compose-run otelcol-contrib scrapes the Docker Desktop Linux VM, not the macOS host. Use compose only to **validate config/exporter wiring**, not to mirror real host signals. For real macOS host metrics, users should run the native binary directly.

The compose file:

- Runs `otel/opentelemetry-collector-contrib:latest` with `pid: host`, `network_mode: host`, and `/:/hostfs:ro,rslave` bind-mount.
- Emits all scrapers with `root_path: /hostfs` and a reasonable filesystem/fstype exclude list.
- Exports to a `debug/detailed` sink so tests can assert which scrapers produced data.

This validates the receiver path on Linux hosts and the code path on macOS (even if the data is about the VM). Real macOS host metrics require a native collector.

## Installation

Not installable on behalf of the user — `hostmetrics` is built into `otelcol-contrib`. The `noemata collect` install flow handles the collector binary itself.

## Open questions / gotchas

1. **macOS disk scraping is effectively broken on prebuilt binaries.** Detection should: (a) probe whether the collector binary is cgo-enabled (or which distribution it came from), (b) warn when offering `disk` on darwin with a non-cgo build, or (c) prefer the Homebrew formula.
2. **`root_path` on non-Linux**: silently ignored. Don't expose it in the CLI config when host is darwin/windows.
3. **Process scraper on macOS without root**: partial data only (invoking user's processes). Either disable `process` by default on darwin or show a "only your own processes" notice.
4. **APFS compression ≠ swap**: macOS `system.paging.*` reflects only actual swap files; transparent compression is invisible.
5. **Windows caveats**: `load` is synthetic. `processes` unsupported. Admin required for cross-user `process` visibility.
6. **`filesystem` scraper noise**: default includes every mount (`tmpfs`, `overlay`, `nsfs`, `fuse.gvfsd-fuse`, ...). Ship with exclude lists.
7. **`network.connections`** walks the TCP table every scrape — expensive on busy hosts. Consider opt-in.
8. **Process cardinality explosion**: one resource per PID per scrape. Filter with `include/exclude` names for anything beyond a laptop.
9. **Entity-event logs**: don't wire unless asked.
10. **Version pinning**: schema drifts between collector releases. Regenerate the detection table per version bump.

## Primary sources

- [Receiver README](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/hostmetricsreceiver/README.md)
- [Scraper dir](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/hostmetricsreceiver/internal/scraper)
- [#20435 process permission flood](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/20435)
- [#24777 process root_path](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/24777), [#35990 filesystem root_path](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/35990)
- [gopsutil#1196 darwin cgo disk](https://github.com/shirou/gopsutil/issues/1196)
