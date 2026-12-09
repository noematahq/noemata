# Host Metrics

System-level metrics scraped directly from the host OS by the OpenTelemetry
[`hostmetricsreceiver`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/hostmetricsreceiver).
Always available.

This integration collects; it ships no frames. Host metrics are OpenTelemetry
data like any other, so the semantic layer (`@opentelemetry/views/hosts`) and
the dashboards (`@opentelemetry/hosts`) live in the `@opentelemetry` pack.
They read data from any collector — this machine, a Kubernetes node agent,
or someone else's. The setup wizard offers this integration for collecting
this machine's metrics. [`claude_code`](../claude_code/README.md) and
[`codex`](../codex/README.md) require it, so installing either enables it.

## Settings

Configure the integration under `integrations.installed.hostmetrics`:

```json
{
  "integrations": {
    "installed": {
      "hostmetrics": {
        "receiver": {
          "enabled": true,
          "collection_interval": "1m",
          "scrapers": { "process": false }
        },
        "metrics": { "process_details": true }
      }
    }
  }
}
```

- `receiver` — whether and how the receiver scrapes. Without this entry, the
  receiver runs every scraper every 30 seconds.
  - `enabled` (required) — `false` turns collection off, including when an
    integration that requires this one is installed.
  - `collection_interval` — time between scrapes, as a duration such as
    `30s` or `5m` (units `ms`, `s`, `m`, `h`, `d`). Defaults to `30s`.
  - `scrapers` — `cpu`, `memory`, `disk`, `filesystem`, `network`, `load`,
    `paging`, `processes`, `system` and `process`, each `true` by default.
    With every scraper off, the integration contributes nothing.
- `metrics` — metric groups beyond the receiver's defaults; see
  [Choosing what a metrics integration collects](../../docs/content/docs/integrations/index.md#choosing-what-a-metrics-integration-collects).

## What it collects

- **CPU** — per-core time (user / system / idle / iowait / …), logical and physical core counts, clock speed, and aggregate load average at 1m/5m/15m.
- **Memory** — used / free / cached / buffered / slab, page size, and the Linux-only available / dirty / shared / hugepage families.
- **Disk** — I/O bytes, operations, time spent, queue depth, pending ops.
- **Filesystem** — bytes and inode usage per mount point, pseudo-filesystems excluded.
- **Network** — bytes, packets, errors, dropped, TCP connections by state, conntrack table size.
- **Paging** — swap usage, page faults, paging operations.
- **Processes** — system-wide count (blocked / running / sleeping / zombies) and process-creation rate.
- **Process** — per-process CPU / memory / disk / thread / FD counters.

Full list with units and proof: [DATA.md](./DATA.md). Which of them the
integration turns on beyond the receiver's defaults, and why, is in the
`@opentelemetry` pack's
[data reference](../../opentelemetry/opentelemetry/frames/README.md#what-the-receivers-leave-off).

## No `service.name`

The pipeline does not set `service.name`. A host is identified by `host.name`
or, in a cluster, `k8s.node.name`. The shared `resource_detection` processor
sets `host.name`. Host surfaces read only resources without `service.name`;
otherwise, the OTel Python SDK's own `system.*` export would double-count the
machine running its process. Setting `service.name` here would make this
machine a fake service and hide it
from the host inventory.

## Prerequisites

None. The integration always detects as available and the receiver reads
`/proc`, `/sys`, and platform-specific probes directly.

Privileged details differ by platform:

| Platform | Process scraper visibility                                       |
| -------- | ---------------------------------------------------------------- |
| Linux    | Own user by default; root for all processes                      |
| macOS    | Own user by default; full visibility needs elevated entitlements |
| Windows  | SeDebugPrivilege for cross-session visibility                    |

## Sample OTel config

With the default settings, the integration contributes the following into the
assembled `collector.yml` (metric-enable blocks elided):

```yaml
receivers:
  host_metrics/hostmetrics:
    collection_interval: 30s
    scrapers:
      cpu: {}
      memory: {}
      disk: {}
      filesystem:
        exclude_fs_types:
          match_type: strict
          fs_types: [autofs, devfs, overlay, tmpfs, proc, sysfs, ...]
      network: {}
      load: {}
      paging: {}
      processes: {}
      system: {}
      process:
        mute_process_all_errors: true

service:
  pipelines:
    metrics/hostmetrics:
      receivers: [host_metrics/hostmetrics]
```

To scope the process scraper to specific binaries, set `meta.processNames`
on the detection result — the integration emits an `include` filter with
`match_type: regexp` and a `<name>.*` pattern per entry.

Mount-path filters are deliberately absent: which paths matter depends on
the deployment rather than on the filesystem. Add `exclude_mount_points` in
`config/collector/overrides/` to configure them per project.
