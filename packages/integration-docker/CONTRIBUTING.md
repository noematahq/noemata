# Docker — engineering notes

## How it works

`detect()` resolves `docker` on PATH; on hit `contribute()` emits a single
`docker_stats/docker` receiver pointed at `unix:///var/run/docker.sock`,
pinned to API v1.44 (Docker Engine 25+ / Docker Desktop 4.27+) and with a
handful of upstream-opt-in metrics enabled (`container.cpu.usage.total`,
memory `total_cache`, network rx/tx packets).

## Running the tests

Unit tests:

```bash
pnpm test:run packages/integration-docker
```

E2E — boots a collector container that reads the Docker socket plus three
workload containers (CPU, memory, network) so the receiver has movement on
every metric family:

```bash
pnpm exec vitest run -c vitest.integration.config.ts packages/integration-docker
```

The E2E asserts:

1. At least one metric from each of the four families
   (`container.cpu.*`, `container.memory.*`, `container.network.*`,
   `container.blockio.*`).
2. Each workload container appears as its own resource (verified via
   `container.name` attribute).
3. The committed sample under `frames/samples/docker.jsonl` is a subset of
   the live capture — sample drift surfaces as a PR diff.

## Harness conventions

- **Bind-mount `/var/run/docker.sock`** read-only into the collector
  container. Docker Desktop / OrbStack / native Docker all expose the socket
  at the same path inside their VMs.
- **`api_version: '1.44'`** is the floor — older API versions cause the
  receiver to refuse to start with `client version too old`.
- **Distroless collector image**: no `docker exec` for filesystem ops; tests
  use a host-side bind-mount of `/out` and read `telemetry.jsonl` from the
  host tmpdir. Health check is exposed via the `health_check` extension on
  a host port.

## Edge cases

- **`provide_per_core_cpu_metrics` no longer exists** — older docs reference
  this option, but it was removed in recent receiver versions. Don't put it
  back; per-core breakdown comes via attributes on the existing CPU metrics.
- **Many containers** → high cardinality. Use `excluded_images` and a
  modest `collection_interval` (default 30s) on busy hosts.
- **Permissions on Linux**: the collector user must be in the `docker`
  group. On macOS the bind-mount through Docker Desktop sidesteps this.
