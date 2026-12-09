# Docker — research

Research for the OpenTelemetry Collector `docker_stats` receiver as the target for this integration. Primary reference is [`receiver/dockerstatsreceiver`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/dockerstatsreceiver) (main branch, snapshot 2026-04-19).

## Detection surface

### Up-front caveat

The receiver's [`metadata.yaml`](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/metadata.yaml) declares `unsupported_platforms: [darwin, windows]`. In practice the receiver works against any reachable Docker daemon (including Docker Desktop on macOS), but the collector release binaries treat darwin/windows as unsupported. The Windows default endpoint (`npipe:////./pipe/docker_engine`) is still wired up in `internal/docker/config.go` — Windows exclusion appears to be a tests-only convention. A detection pass should treat macOS/Windows as **supported, best-effort** and surface a warning.

### `docker` binary discovery

| Platform                                | Typical path                                                                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS Docker Desktop                    | `/usr/local/bin/docker` (Intel) or `/opt/homebrew/bin/docker` (Apple Silicon) — a symlink managed by Docker Desktop that points into `/Applications/Docker.app/Contents/Resources/bin/docker` |
| macOS Colima                            | `$(brew --prefix)/bin/docker` (Homebrew `docker` CLI; Colima provides no CLI itself)                                                                                                          |
| macOS OrbStack                          | `~/.orbstack/bin/docker` plus a PATH shim; OrbStack also symlinks `/var/run/docker.sock` automatically ([OrbStack FAQ](https://docs.orbstack.dev/faq))                                        |
| Linux (apt / `docker-ce` / `docker.io`) | `/usr/bin/docker`                                                                                                                                                                             |
| Linux (yum / dnf)                       | `/usr/bin/docker`                                                                                                                                                                             |
| Linux (snap)                            | `/snap/bin/docker`                                                                                                                                                                            |
| Windows                                 | `C:\Program Files\Docker\Docker\resources\bin\docker.exe`                                                                                                                                     |

Detection strategy: probe `PATH`, then fall back to the table above. `docker -v` exit 0 = present; parse output (`Docker version 27.3.1, build ...`) for the client version.

### Socket / daemon endpoint discovery

Order this chain — stop at the first that answers `/_ping`:

1. **`DOCKER_HOST` env var** — authoritative override. Schemes: `unix://`, `tcp://`, `ssh://`, `npipe://`. `ssh://` is not directly usable by the receiver (it needs a real HTTP endpoint) — flag it.
2. **`DOCKER_CONTEXT` env var** / `docker context show`. Resolve with `docker context inspect <name> --format '{{.Endpoints.docker.Host}}'` ([docs](https://docs.docker.com/reference/cli/docker/context/inspect/)). `docker context ls` lists all contexts and marks the active one with `*`.
3. **Platform defaults:**

| Platform                             | Default socket                                                                                                                                                                                                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux / generic                      | `unix:///var/run/docker.sock`                                                                                                                                                                                                                                                                                 |
| macOS Docker Desktop ≥ 4.13          | `unix://$HOME/.docker/run/docker.sock` — Docker Desktop optionally symlinks this to `/var/run/docker.sock`, but the symlink is opt-in and frequently missing on fresh installs ([for-mac#6545](https://github.com/docker/for-mac/issues/6545), [for-mac#7127](https://github.com/docker/for-mac/issues/7127)) |
| macOS Colima                         | `unix://$HOME/.colima/default/docker.sock` (profile name replaces `default`; `colima list` reveals it)                                                                                                                                                                                                        |
| macOS OrbStack                       | `unix://$HOME/.orbstack/run/docker.sock`; auto-symlinks `/var/run/docker.sock`                                                                                                                                                                                                                                |
| macOS Rancher Desktop (moby backend) | `unix://$HOME/.rd/docker.sock`                                                                                                                                                                                                                                                                                |
| Windows                              | `npipe:////./pipe/docker_engine`                                                                                                                                                                                                                                                                              |
| Podman (rootless, docker-compat)     | `unix:///run/user/$UID/podman/podman.sock`                                                                                                                                                                                                                                                                    |
| Podman (rootful, docker-compat)      | `unix:///run/podman/podman.sock`                                                                                                                                                                                                                                                                              |

4. **TCP daemon**: `tcp://<host>:2375` (plain) or `tcp://<host>:2376` (TLS — requires `ca.pem`, `cert.pem`, `key.pem`; the receiver's `tls:` block accepts these via `configtls.ClientConfig`).

### Permissions

- **Linux**: socket is `root:docker` mode `0660`. Run as root or as a user in the `docker` group (`getent group docker`). In a collector container, use `--group-add <docker-gid>` or UID 0 ([README permissions](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/README.md#docker-socket-permissions), [#11791](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/11791)).
- **macOS Docker Desktop**: the user who launched Docker Desktop owns `~/.docker/run/docker.sock`; usually no special permissions are needed. Sandbox restrictions on `/var/run/docker.sock` may still bite if a client insists on that path and the symlink is disabled.
- **macOS Colima/OrbStack/Rancher**: sockets under `$HOME/...` owned by the user — no group wrangling.
- **Windows**: named pipe requires membership in `docker-users`.
- **Podman rootless**: socket is `0600` under the user's XDG runtime dir — fine for the user, invisible to root-only collectors.

### Health checks

In priority order:

1. `curl --unix-socket <path> http://localhost/_ping` — cheapest; returns `OK` + `API-Version` / `Docker-Experimental` headers.
2. `docker version --format '{{.Server.APIVersion}} {{.Server.Version}}'` — confirms client+daemon handshake; surfaces negotiated API version (use to pick `api_version`).
3. `docker info --format '{{.ServerVersion}} {{.OSType}} {{.CgroupVersion}}'` — surfaces cgroup version, which determines which metrics will be populated. cgroups v1-only metrics are silently empty on v2 hosts and vice-versa.

### API version negotiation

From [`receiver.go`](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/receiver.go):

```go
defaultDockerAPIVersion         = docker.MustNewAPIVersion("1.44")
minimumRequiredDockerAPIVersion = docker.MustNewAPIVersion("1.25")
```

Default is **`1.44`** (Docker Engine 25.0+). The README states the client auto-negotiates when `api_version` is empty, but the factory still pins `1.44`. Set `api_version` when: (a) pointing at an older daemon — pin `"1.25"` minimum; (b) talking to Podman with an older compat shim; (c) targeting a feature gated on a specific version.

**Must be quoted string in YAML** — passing `1.44` as a float triggers a specific hinted error from `Unmarshal`.

## Emitted data schema

Source: [`metadata.yaml`](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/metadata.yaml) + [`documentation.md`](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/documentation.md). `sem_conv_version: 1.40.0`. Every metric is `Development` stability.

### Resource attributes (per container)

| Attribute                | Default | Source                        |
| ------------------------ | ------- | ----------------------------- |
| `container.id`           | yes     | container inspect `Id`        |
| `container.name`         | yes     | `Name` (leading `/` stripped) |
| `container.image.name`   | yes     | `Config.Image`                |
| `container.hostname`     | yes     | `Config.Hostname`             |
| `container.runtime`      | yes     | literal `"docker"`            |
| `container.image.id`     | no      | `Image` (sha256)              |
| `container.command_line` | no      | joined `Config.Cmd`           |

Plus user-defined attributes via `container_labels_to_metric_labels` and `env_vars_to_metric_labels` (emitted as **datapoint attributes**, not resource attributes — despite the "metric labels" name).

### Default-enabled metrics

| Name                                           | Type                             | Unit      | Attributes                                  | Description                                                           |
| ---------------------------------------------- | -------------------------------- | --------- | ------------------------------------------- | --------------------------------------------------------------------- |
| `container.blockio.io_service_bytes_recursive` | Sum cumulative monotonic int     | By        | `device_major`, `device_minor`, `operation` | Bytes to/from disk (cgroup+descendants)                               |
| `container.cpu.usage.total`                    | Sum cumulative monotonic int     | ns        | —                                           | Total CPU time                                                        |
| `container.cpu.usage.kernelmode`               | Sum cumulative monotonic int     | ns        | —                                           | Kernel-mode CPU time                                                  |
| `container.cpu.usage.usermode`                 | Sum cumulative monotonic int     | ns        | —                                           | User-mode CPU time                                                    |
| `container.cpu.utilization`                    | Gauge double                     | 1         | —                                           | Percent of CPU used (new name for deprecated `container.cpu.percent`) |
| `container.memory.usage.total`                 | Sum cumulative non-monotonic int | By        | —                                           | Memory usage excluding cache                                          |
| `container.memory.usage.limit`                 | Sum cumulative non-monotonic int | By        | —                                           | Memory limit (n/a Windows)                                            |
| `container.memory.percent`                     | Gauge double                     | 1         | —                                           | % memory used (n/a Windows)                                           |
| `container.memory.file`                        | Sum cumulative non-monotonic int | By        | —                                           | Filesystem cache (cgroup v2 only)                                     |
| `container.memory.total_cache`                 | Sum cumulative non-monotonic int | By        | —                                           | Total cache (cgroup v1 only, n/a Windows)                             |
| `container.network.io.usage.rx_bytes`          | Sum cumulative monotonic int     | By        | `interface`                                 | Bytes received                                                        |
| `container.network.io.usage.tx_bytes`          | Sum cumulative monotonic int     | By        | `interface`                                 | Bytes sent                                                            |
| `container.network.io.usage.rx_dropped`        | Sum cumulative monotonic int     | {packets} | `interface`                                 | Incoming drops                                                        |
| `container.network.io.usage.tx_dropped`        | Sum cumulative monotonic int     | {packets} | `interface`                                 | Outgoing drops                                                        |

### Opt-in metrics (disabled by default)

- **BlockIO (cgroup v1 only unless noted)**: `container.blockio.io_merged_recursive`, `io_queued_recursive`, `io_service_time_recursive`, `io_serviced_recursive`, `io_time_recursive`, `io_wait_time_recursive`, `sectors_recursive`. All `Sum/cumulative/monotonic/int` with `device_major`, `device_minor`, `operation`.
- **CPU**: `container.cpu.limit` ({cpus}, Gauge double — only if `--cpus`/`--cpuset-cpus`/`--cpu-quota` set); `container.cpu.logical.count` ({cpus}, Gauge int); `container.cpu.shares` (1, Gauge int); `container.cpu.throttling_data.periods`/`throttled_periods` (Sum, {periods}); `container.cpu.throttling_data.throttled_time` (ns, Sum); `container.cpu.usage.percpu` (ns, Sum, `core` attribute, **cgroup v1 only** — replaces removed `provide_per_core_cpu_metrics` config flag); `container.cpu.usage.system` (ns, Sum — system-wide, not container).
- **Memory (by)**: `active_anon`, `active_file`, `anon` (v2), `cache` (v1), `dirty` (v1), `fails`, `hierarchical_memory_limit` (v1), `hierarchical_memsw_limit` (v1), `inactive_anon`, `inactive_file`, `mapped_file` (v1), `rss` (v1), `rss_huge` (v1), full `total_*` family (v1), `unevictable`, `usage.max`, `writeback` (v1). All `Sum non-monotonic`.
- **Memory counters ({faults}/{operations})**: `pgfault`, `pgmajfault`, `pgpgin`, `pgpgout`, `total_*` siblings.
- **Network (all require `interface`, Sum monotonic)**: `rx_errors`, `rx_packets`, `tx_errors`, `tx_packets` (errors n/a Windows).
- **PIDs**: `container.pids.count`, `container.pids.limit` — `Sum non-monotonic {pids}`; require API 1.23+ and kernel ≥ 4.3 with pids cgroup.
- **Lifecycle**: `container.restarts` (Sum monotonic `{restarts}`); `container.uptime` (Gauge double, seconds).

### Receiver config surface worth exposing

From [`config.go`](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/config.go) and [`internal/docker/config.go`](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/internal/docker/config.go):

| Option                               | Default                                                                            | Notes                                                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `endpoint`                           | `unix:///var/run/docker.sock` (posix) / `npipe:////./pipe/docker_engine` (Windows) | Required in practice                                                                                                     |
| `collection_interval`                | `10s`                                                                              | From `scraperhelper.ControllerConfig`                                                                                    |
| `initial_delay`                      | `1s`                                                                               | —                                                                                                                        |
| `timeout`                            | `5s`                                                                               | Per-request HTTP timeout                                                                                                 |
| `api_version`                        | `"1.44"` / auto if empty                                                           | Must be string in YAML. Min `1.25`                                                                                       |
| `container_labels_to_metric_labels`  | `{}`                                                                               | `label_name -> metric_label_key`                                                                                         |
| `env_vars_to_metric_labels`          | `{}`                                                                               | `ENV_NAME -> metric_label_key`. Only env vars declared via `docker run -e` are visible                                   |
| `excluded_images`                    | `[]`                                                                               | Literals, globs (`*[]{}?`), or `/regex/`. `!` prefix negates                                                             |
| `stream_stats`                       | `false`                                                                            | Persistent `docker stats` stream per container instead of per-scrape connection — lower overhead, higher socket pressure |
| `tls`                                | nil                                                                                | `configtls.ClientConfig` — `ca_file`, `cert_file`, `key_file`, `insecure_skip_verify`. Required for `tcp://...:2376`     |
| `metrics.<name>.enabled`             | per defaults above                                                                 | Per-metric enable/disable                                                                                                |
| `resource_attributes.<name>.enabled` | per defaults above                                                                 | Per-resource-attr enable/disable                                                                                         |

**Removed / deprecated — do NOT re-introduce:** `provide_per_core_cpu_metrics` (removed in ScraperV2 — use `metrics.container.cpu.usage.percpu.enabled: true`); `container.cpu.percent` (removed in v0.89+ — emit `container.cpu.utilization`). The current [`docker_integration.ts`](./docker_integration.ts) still sets `provide_per_core_cpu_metrics: true`, which is a no-op and should be replaced.

## Log and trace emission

- **Traces**: none. Docker Engine has no trace concept.
- **Logs**: `docker_stats` is metrics-only. Two complementary paths:
  1. **[`filelog` receiver](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/filelog)** tailing `/var/lib/docker/containers/*/*-json.log` (default `json-file` driver). Each line is `{"log": "...", "stream": "stdout|stderr", "time": "..."}`. On macOS this path is inside the Docker Desktop VM — not reachable from the host without a sidecar container that bind-mounts `/var/lib/docker/containers`. On Linux the collector needs read access (root, or a group that owns the dir — no default).
  2. **[`docker_observer` extension](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/extension/observer/dockerobserver)** feeding the [`receiver_creator`](https://github.com/open-telemetry/opentelemetry-collector-contrib/tree/main/receiver/receivercreator) — watches Docker events (API v1.44+), instantiates per-container receivers (e.g. nginx, redis) from labels. Useful for label-driven auto-instrumentation.

For log shipping, a good pragmatic answer: on Linux, `filelog` against `/var/lib/docker/containers/**/*-json.log` with a regex operator extracting `log`/`stream`/`time`; on macOS, skip host-side log collection and use the Docker `otlp` log driver or a sidecar.

## Docker-compose test setup

See [`docker-compose.yml`](./docker-compose.yml). The **collector runs on the host** (reaching the Docker socket directly); compose is **only a workload generator**. Containers must run long enough for the 10s default scrape to land multiple times, and image names must be distinctive so `excluded_images` logic can be exercised.

The compose file spins up:

- `idle-nginx` — low CPU, some memory (baseline idle container).
- `cpu-burn` — `stress-ng` with 70% CPU load, `--cpus 1.0` and `--mem-limit 256m` set, so `container.cpu.limit` and `container.cpu.throttling_data.*` have data.
- `mem-churn` — `stress-ng --vm` allocating 128 MiB, exercising `memory.usage.*` and `memory.fails`.
- `redis-chatter` + `redis-client` — paired containers generating network RX/TX so `container.network.io.usage.*` has data.
- `excluded-noise` — `busybox:latest` log-spammer used to validate `excluded_images: [busybox:*]`.

All containers carry `noemata.role` / `noemata.tier` labels and an `APP_VERSION` env var so `container_labels_to_metric_labels` and `env_vars_to_metric_labels` can be exercised end-to-end.

Matching host-side receiver config:

```yaml
receivers:
  docker_stats:
    endpoint: unix:///var/run/docker.sock # or $HOME/.docker/run/docker.sock on Docker Desktop
    collection_interval: 5s
    container_labels_to_metric_labels:
      noemata.role: role
      noemata.tier: tier
    env_vars_to_metric_labels:
      APP_VERSION: app_version
    excluded_images:
      - busybox:*
    metrics:
      container.cpu.usage.percpu: { enabled: true }
      container.pids.count: { enabled: true }
      container.uptime: { enabled: true }
      container.restarts: { enabled: true }
```

## Open questions / gotchas

1. **Platform declaration vs reality** — `metadata.yaml` lists darwin/windows as unsupported but the code targets them and official `otelcol-contrib` binaries exist for both. Treat as "supported, best-effort" and warn.
2. **macOS socket two-step** — Docker Desktop 4.13+ moved the default to `~/.docker/run/docker.sock`. Whether `/var/run/docker.sock` also works depends on the user having checked "Allow the default Docker socket to be used" during install ([for-mac#7127](https://github.com/docker/for-mac/issues/7127)). Detect both; prefer whichever pings successfully.
3. **OrbStack hijacks `/var/run/docker.sock`** — OrbStack silently updates the symlink. If both Docker Desktop and OrbStack are installed, the symlink points at whichever was started last. Always resolve the symlink and name the underlying engine.
4. **Colima profiles** — the socket path embeds the profile name (`~/.colima/<profile>/docker.sock`); `default` is just the default profile. Use `colima list --json` or inspect `DOCKER_HOST` / context.
5. **API version as float** — YAML `api_version: 1.44` parses as a float and `Unmarshal` catches it with a hinted error; users still trip over this.
6. **cgroup version determines metric populations** — Enable v2-only metrics (`memory.file`, `memory.anon`) or v1-only metrics (`memory.cache`, `memory.rss`, `total_*`/`*_recursive` blockio) based on `docker info → CgroupVersion`. Otherwise the user sees empty series and blames the receiver.
7. **Rootless Docker / Podman** — Socket is under `$XDG_RUNTIME_DIR`, which differs between login shells and systemd services; `DOCKER_HOST` is the sane discovery channel.
8. **Windows pipe + TLS** — `npipe://` is fine for local; there's no TLS version. The `tls:` block is only meaningful for `tcp://` endpoints.
9. **Container count blowup** — every scrape enumerates all running containers; `excluded_images` filtering is **client-side** after listing. On hosts with hundreds of containers, raise `timeout` and consider `stream_stats: true`.
10. **Known receiver issues** — track label `receiver/dockerstats` on contrib; the permissions/non-root image story is [#11791](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/11791). ScraperV1→V2 migration is complete as of v0.71; renamed BlockIO metrics and non-monotonic memory sums are the main back-compat surprises.

## Primary sources

- [receiver/dockerstatsreceiver README](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/README.md)
- [receiver/dockerstatsreceiver metadata.yaml](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/metadata.yaml)
- [receiver/dockerstatsreceiver documentation.md](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/documentation.md)
- [receiver/dockerstatsreceiver config.go](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/config.go)
- [receiver/dockerstatsreceiver factory.go](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/receiver/dockerstatsreceiver/factory.go)
- [internal/docker config.go](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/internal/docker/config.go)
- [extension/observer/dockerobserver README](https://github.com/open-telemetry/opentelemetry-collector-contrib/blob/main/extension/observer/dockerobserver/README.md)
- [Docker CLI env vars](https://docs.docker.com/reference/cli/docker/#environment-variables)
- [docker context inspect](https://docs.docker.com/reference/cli/docker/context/inspect/)
- [Docker Desktop Mac install](https://docs.docker.com/desktop/setup/install/mac-install/)
- [docker/for-mac#6545](https://github.com/docker/for-mac/issues/6545), [for-mac#7127](https://github.com/docker/for-mac/issues/7127)
- [OrbStack FAQ](https://docs.orbstack.dev/faq), [OrbStack vs Colima](https://docs.orbstack.dev/compare/colima)
- [Receiver permissions issue #11791](https://github.com/open-telemetry/opentelemetry-collector-contrib/issues/11791)
