# Host Metrics — engineering notes

## How it works

The integration always detects as available; `contribute()` emits a single
`hostmetrics/hostmetrics` receiver with the nine baseline scrapers (cpu,
memory, disk, filesystem, network, load, paging, processes, process). The
per-process filter is controlled via `detection.meta.processNames`; if empty
the scraper collects all visible processes.

## Running the tests

Unit tests — no docker, fast:

```bash
pnpm test:run packages/integrations/hostmetrics
```

End-to-end — spins up a collector + workload container via
`docker-compose.yml`, points the file exporter at a host-side tmpdir, and
asserts every scraper emits records:

```bash
pnpm exec vitest run -c vitest.integration.config.ts packages/integrations/hostmetrics
```

The E2E reads `samples/hostmetrics.jsonl` (a reviewed file-exporter
snapshot) and fails if the live capture doesn't cover every metric name in
the sample. Updating the sample is a deliberate PR change — copy the latest
capture into `samples/` after validating it locally.

## Harness conventions

- **Host-side bind-mount of `/out`** — the `otel/opentelemetry-collector-contrib`
  image is distroless (no shell, no `cat`, no `rm`), so the test reads
  `telemetry.jsonl` directly from the host tmpdir.
- **`/tmp` (not `os.tmpdir()`)** — macOS vitest workers get a sandboxed
  `$TMPDIR` under `/var/folders/...` that isn't reliably shared into Docker
  Desktop's VM.
- **No docker healthcheck on the collector service** — distroless again.
  The test polls the `health_check` extension on a host-exposed port.
- **`ro` bind mount of `/` → `/hostfs`, not `ro,rslave`** — Docker Desktop
  on macOS refuses the `rslave` propagation flag.

## Edge cases

- **Docker Desktop on macOS scrapes the Linux VM, not macOS** — the compose
  stack exists to validate wiring, not to attest to macOS-host data. For
  true-host metrics run the collector binary natively.
- **High cardinality on machines with many disks / NICs / processes**:
  default `collection_interval: 30s` keeps it in check, but the process
  scraper can explode if you run with millions of short-lived workers.
- **`process` scraper errors on forbidden processes** — `mute_process_*_error: true`
  suppresses the noisy logs; the integration always sets these.
