# Production server memory controls

Measure the packaged production server against an isolated ClickHouse, with a
fresh server process and deployment state for every case. Browser compilation
runs in a separate Chromium container. Report server RSS, cgroup memory, browser
PSS and per-isolate heaps separately. See the measured results in
[`dev-docs/performance-findings.md`](../../../../dev-docs/performance-findings.md#server-and-startup).

Run from the repository root. Docker must provide eight CPUs. The examples use
ARM64 Linux, Node 24.21.0 and an 8 GiB server limit. The server, database and browser
containers have separate memory limits. No command uses the shared demo database.
The names and host ports below are reserved for this harness; use an idle machine.

## Prepare

Build before starting measurements. Keep the server source maps from this build
for allocation attribution; rebuilding replaces the maps.

```sh
pnpm --filter noemata build:dist
node apps/noemata-app/benchmarks/server_memory/bundle.ts
docker network create noemata-memory-d740
docker run -d --name noemata-memory-ch --network noemata-memory-d740 \
  --memory=2g --cpus=2 -p 127.0.0.1:18163:8123 \
  -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:26.10.3.7
docker run -d --name noemata-memory-server --network noemata-memory-d740 \
  --memory=8g --memory-swap=8g --cpuset-cpus=0-7 \
  node:24.21.0-bookworm-slim sleep infinity
docker exec noemata-memory-server mkdir /app
docker cp apps/noemata-cli/.build/dist/. noemata-memory-server:/app/
docker exec -w /app noemata-memory-server corepack pnpm install --prod --ignore-scripts
docker cp apps/noemata-app/.build/memory-benchmark/prepare.mjs noemata-memory-server:/app/
docker cp test-output/server-memory/packs.json noemata-memory-server:/app/
docker cp apps/noemata-app/benchmarks/server_memory/probe.mjs noemata-memory-server:/app/
docker cp apps/noemata-app/benchmarks/server_memory/worker_profiles.mjs noemata-memory-server:/app/
for mode in idle pages catalog workflow workflow-inline; do
  docker exec -w /app noemata-memory-server node /app/prepare.mjs "/fixtures/$mode" /app/packs.json "$mode"
done
docker commit noemata-memory-server noemata-memory-runtime:d740
node apps/noemata-app/benchmarks/server_memory/seed.mjs
```

Wait for ClickHouse to answer `/ping` before preparation. `seed.mjs` replaces only
the seven synthetic OTel tables in that disposable container. Its data covers 26
hours before and three hours after the seed timestamp; reseed before a later run.
The prepared image contains random deployment keys and must not be published.
Save `/app/pnpm-lock.yaml` and the image ID with results: the packaged manifest
allows external dependency ranges, so a fresh install can resolve newer versions.

Start the local OTLP sink in a second terminal and keep it alive throughout the
matrix. `host.docker.internal` is provided by Docker Desktop; on Linux add its
host-gateway mapping to both builder and measured-container commands.

```sh
node apps/noemata-app/benchmarks/server_memory/sink.mjs test-output/server-memory/otlp.jsonl
```

Prepare Chromium separately. These installs happen outside the measured processes.

```sh
docker run -d --name noemata-memory-browser --network noemata-memory-d740 \
  --memory=4g --memory-swap=4g --cpuset-cpus=0-7 \
  node:24.21.0-bookworm-slim sleep infinity
docker exec noemata-memory-browser sh -c 'apt-get update && apt-get install -y --no-install-recommends chromium'
docker exec noemata-memory-browser mkdir /browser
docker exec -w /browser noemata-memory-browser corepack pnpm add playwright@1.56.1
docker cp apps/noemata-app/benchmarks/server_memory/browser.mjs noemata-memory-browser:/browser/
```

Record the frozen runtime and input hashes before running the matrix:

```sh
node apps/noemata-app/benchmarks/server_memory/environment.ts
```

Pass a source revision as its first argument when the bundle was built from a
known earlier revision. Preserve matching source maps with that bundle.

## Run

Every measurement acquires the repository checks lock. The matrix rotates six
cases across three repetitions. `--resume` skips labels in `completed.jsonl`;
failed directories remain for diagnosis and must be moved before retrying that
label. The harness never overwrites a result directory. Move the previous output
directory before preparing a fresh fixture; `bundle.ts` refuses to replace saved
pack inputs.

```sh
node apps/noemata-app/benchmarks/server_memory/matrix.mjs
node apps/noemata-app/benchmarks/server_memory/run.mjs workflow natural-cadence 3
python3 -B apps/noemata-app/benchmarks/server_memory/summarize.py \
  test-output/server-memory test-output/server-memory/results.json
```

- `idle`: workflows disabled, no browser.
- `catalog`: scheduler enabled, all 305 workflow definitions disabled.
- `workflow`: only the shipped `service_error_rate` workflow enabled. Verify
  successful outcome, evaluated rows and the occurrence timestamp in the output.
- `workflow-inline`: the same definition with server workers disabled.
- `workflow-sql-inline`: only the SQL pool is disabled; telemetry workers remain enabled.
- `pages`: workflows disabled; a fresh Chromium context renders populated
  Services, `service-0` Overview and Hosts through the production `/render` route.
  Each navigation creates a fresh page document. The first has a cold browser
  cache; subsequent routes can reuse downloaded assets. The full application
  navigation shell is outside this test.

Single-occurrence controls avoid starting immediately before the next scheduled
occurrence. Natural-cadence runs preserve the shipped five-minute schedule. Each
case observes another 60 seconds after completion. No normal run forces GC.

Probe output and commands belong in `/measurement`, outside the watched workspace.
Putting samples under `/fixtures/<mode>` triggers file-watch activity and invalidates
file-store allocation measurements. Never combine such preflights with normal runs.
`process.memoryUsage().rss` and `resourceUsage().maxRSS` include all threads; do not
sum them across isolates. The probe records process CPU separately from thread CPU.
Normal worker heap observations come from the existing OTLP per-thread metrics.

## Attribute allocations and retained objects

Diagnostic runs enable 64 KiB V8 allocation sampling, including collected objects,
and heap snapshots. Their RSS, CPU and render times must not enter normal comparisons.
Snapshots force collection and report surviving objects, not historical allocations.

```sh
node apps/noemata-app/benchmarks/server_memory/run.mjs idle diagnostic-idle 1 profile
node apps/noemata-app/benchmarks/server_memory/run.mjs catalog diagnostic-catalog 1 profile
node apps/noemata-app/benchmarks/server_memory/run.mjs pages diagnostic-pages 1 profile
node apps/noemata-app/benchmarks/server_memory/run.mjs workflow diagnostic-workflow 1 profile
node apps/noemata-app/benchmarks/server_memory/allocation_summary.mjs \
  test-output/server-memory/diagnostic-workflow/workload-0.heapprofile \
  test-output/server-memory/diagnostic-workflow/allocations.json
python3 -B apps/noemata-app/benchmarks/server_memory/heap_summary.py \
  test-output/server-memory/diagnostic-workflow/retained-0.heapsnapshot \
  test-output/server-memory/diagnostic-workflow/heap.json
python3 -B -m unittest discover -s apps/noemata-app/benchmarks/server_memory -p 'test_*.py'
```

The allocation summarizer accepts an optional third argument for archived server
source maps; otherwise it reads `apps/noemata-app/.build/server`. It assigns each sample to its nearest repository source
frame, including dependency calls beneath that frame. Sampling estimates cumulative
allocated bytes. The heap summarizer computes dominators after excluding weak
edges; ephemeron handling is approximate. Dominated sizes exclude shared children
retained through another path. Query-node shapes are a heuristic; use constructor
counts when distinguishing `QueryNodeBase` from another object with `kind` and `body`.
Worker snapshot IDs map to thread IDs through `worker-inspector.jsonl`. Run both
summarizers for every diagnostic case, naming their outputs `heap.json` and
`allocations.json`. Summarize each worker snapshot as `retained-worker-N.summary.json`.
Then write the compact report:

```sh
python3 -B apps/noemata-app/benchmarks/server_memory/report.py \
  test-output/server-memory test-output/server-memory/results.json
```

## Cleanup

Stop the sink with SIGTERM. Remove only these harness-owned containers and image:

```sh
docker rm -f noemata-memory-run noemata-memory-server noemata-memory-browser noemata-memory-ch
docker image rm noemata-memory-runtime:d740
docker network rm noemata-memory-d740
```

Raw data remains under ignored `test-output/server-memory`. Commit compact results
and the environment manifest, without prepared configs, deployment keys or heap
snapshots. This harness changes no application behavior.
