# Docker

Per-container CPU / memory / network / block-I/O metrics via the OpenTelemetry
[`docker_stats` receiver](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/dockerstatsreceiver).

## What it collects

Per-container metrics, keyed by `container.id` and `container.name`:

- **CPU** — total / kernel-mode / user-mode / host-wide time, a utilization
  gauge, the container's quota and shares (`container.cpu.limit` where it
  declares one), and the cgroup throttling counters.
- **Memory** — usage, limit, peak, file cache, allocation failures, a derived
  percentage of limit, and the raw cgroup accounting (anon/file/rss, page
  faults, writeback).
- **Network** — bytes / packets / dropped / errors per interface, rx and tx.
- **Block I/O** — byte counters per device, plus queue depth, merges, service
  time and wait time on cgroup v1.
- **Lifecycle** — uptime, restarts, and the PID count against its limit.

Everything the receiver ships disabled is collected except
`container.cpu.usage.percpu` (cores × containers per scrape), which is opt-in.
A metric the host's cgroup version doesn't support simply emits nothing.

Full schema with units, verified attribute coverage, and the counter/level
idioms: [`frames/README.md`](./frames/README.md).

## Prerequisites

- Docker daemon API ≥ v1.44 (Docker Engine 25+ / Docker Desktop 4.27+).
- The Docker daemon must be running when `noemata compose up` starts. `noemata compose up`
  omits the `docker_stats/docker` receiver when no daemon accepts connections
  on the Docker socket. Start Docker and run `noemata compose up` again to collect
  Docker metrics.
- The collector process needs read access to the Docker socket
  (`/var/run/docker.sock`).
  - **Linux**: add the collector's user to the `docker` group.
  - **macOS / OrbStack / Docker Desktop**: bind-mount the socket into the
    collector container if you run it containerized.

## Sample OTel config

The integration contributes a `docker_stats/docker` receiver with every opt-in
metric enabled:

```yaml
receivers:
  docker_stats/docker:
    endpoint: unix:///var/run/docker.sock
    api_version: '1.44'
    collection_interval: 30s
    metrics:
      container.cpu.limit:
        enabled: true
      # …56 in total; see frames/README.md for the full inventory
service:
  pipelines:
    metrics:
      receivers: [docker_stats/docker]
```

Turn groups off (or the per-core one on) under
`integrations.installed.docker.metrics` in `noemata.json`:
`cgroup_memory` and `block_io_details` default to `true`, `per_core_cpu` to
`false`.

To skip noisy images, set `excluded_images: ['my-noisy-image:*']` on the
receiver.
