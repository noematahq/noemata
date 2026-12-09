# Unattended workflow benchmarks

Run a comparison as one Google Cloud Batch task on an `n2-standard-4` Spot VM.
Batch removes the VM when the task ends. `max_duration_seconds` bounds each
attempt, including setup and uploads. One retry is allowed; the maximum allocated
task time is twice that limit. Each attempt starts both revisions from scratch.
Do not combine partial attempts into a comparison.

The runner consumes trusted replay fixtures and revision-specific harness archives.
The harness contract is the workflow replay harness used for #3016: `bench/run.mjs`,
`build.mjs`, `register.mjs`, `delivery.mjs`, and `sink.mjs`. It checks state/output
hashes and delivered telemetry. The adapter rejects missing lifecycle anchors.
Changes to the production worker protocol still require updating and validating the
revision's harness. Archive those changes with the result; do not substitute a new
harness when interpreting an old measurement.

## Run

1. Fetch the exact commits locally. Copy `job.example.json` and update the job ID, commits, and archive paths.
   Its fields follow `BenchmarkJob` in `types.ts`. Use immutable 40-character commit hashes, a versioned Batch Debian
   image, exact Node/pnpm versions, and paths to the fixture/harness tarballs relative
   to the JSON. Harness archives contain `bench/`; the shared fixture archive supplies
   `bench/fixtures`, `bench/expected`, and the expected output metadata. Source archives
   are created directly from Git, excluding uncommitted work.
2. For a normal comparison use `ticks: 600`, `repeats: 2`, `pacing_ms: 50`, and
   `max_duration_seconds: 7200`. Each tick evaluates ten owners. A diagnostic run
   has the same occurrence count as a timing run. Use 30 ticks and one repeat only
   to verify the runner, not to draw performance conclusions.
3. Prepare, submit, and leave the job running:

   ```sh
   node apps/noemata-app/benchmarks/jobs/cli.mts prepare job.json test-output/job
   node apps/noemata-app/benchmarks/jobs/cli.mts submit job.json test-output/job
   ```

4. Schedule one follow-up in the current Codex chat near expected completion. Include
   the absolute config/output paths and these instructions: run `status` once; stay
   quiet and reschedule with a longer delay if unchanged; on completion run `fetch`,
   inspect the compact summary and artifact validation, report completion/failure,
   and disable the follow-up. Do not keep an active model turn polling the job.
   Desktop follow-ups require the app to be running. Job completion and VM cleanup
   do not require the app.

   ```sh
   node apps/noemata-app/benchmarks/jobs/cli.mts status job.json test-output/job
   node apps/noemata-app/benchmarks/jobs/cli.mts fetch job.json test-output/job
   node apps/noemata-app/benchmarks/jobs/cli.mts cancel job.json test-output/job
   ```

`fetch` verifies every artifact checksum before printing the primary summary.
Downloads are stored under `dist/attempts/` inside the output directory so repository
type checks exclude archived TypeScript and worker bundles.
Cloud transfer progress and diagnostics are saved to `cloud.log` in the output
directory. Inspect that file when a cloud command fails.
A `complete.json` marker is uploaded last. An attempt without it is incomplete,
even if its last measurement finished. The immutable input bundle includes source
archives, fixtures, the exact runner, harnesses, configuration, and SHA-256 inventory.
Do not publish these bundles: replay fixtures and heap snapshots can contain data.

## Artifacts

Each run retains `result.json`, stdout/stderr, and the replay correctness hash.
Primary summaries include CPU, wall time, peak RSS, sampled peak combined heap,
and remaining RSS/heap. Raw results retain per-isolate heap statistics and warmed
main/worker/process CPU. RSS belongs to the process: do not sum worker RSS.
The HTTP collector runs separately and is excluded from the measured process.

Separate diagnostic runs produce, for the main thread and each enabled SQL and
telemetry worker:

- `.cpuprofile`, with a 1 ms sampling interval, readable in Chrome DevTools.
- `.heapprofile`, with 1 MiB allocation sampling and collected objects included.
- Heap snapshots after collection at the warm checkpoint and with owners still
  live at completion. The main thread also has a snapshot after owner/pool release.
- JSONL phase markers, GC events, heap-space/external/ArrayBuffer samples, and
  per-thread/process CPU counters. Timestamps include the isolate time origin.
- Linux memory maps, `smaps`, `smaps_rollup`, process status, and kernel thread
  counters at main-thread checkpoints.

Worker diagnostics execute as pool tasks. Piscina atomics remain at their defaults.
An idle worker blocked by atomics cannot execute periodic sampling callbacks; use
phase markers and task-driven checkpoints when interpreting gaps. Main and worker
profile boundaries are recorded independently.

Both worker bundles and source maps are archived. Diagnostic CPU/RSS measurements
are excluded from primary summaries: forced GC, snapshots and profiling affect
allocation and RSS. Heap snapshots describe V8 objects; they do not account for all
native memory. JavaScript CPU profiles do not attribute background V8 compilation
or GC threads to native stacks. Use the existing soak native-memory/perf tooling
for a follow-up when those counters dominate.

## Cloud setup and costs

Use a dedicated private bucket in the VM region with uniform access and public
access prevention. Enable `batch.googleapis.com`. Give the job service account
`roles/batch.agentReporter` and `roles/logging.logWriter` on the project, and
`roles/storage.objectAdmin` only on that bucket. The submitter needs Batch job
creation and service-account impersonation permissions. No service-account keys
are copied to the VM.

The configured project uses `gs://noemata-benchmark-artifacts` in `europe-west4` and
`benchmark-batch@noemata.iam.gserviceaccount.com`. Cache keys contain Node/pnpm versions
and the lockfile hash; dependency installation uses `--frozen-lockfile --ignore-scripts`.
Caching is optional and a cache failure falls back to fetching pinned dependencies.
The repository's checks lock encloses each replay measurement. No installation,
compression, or artifact upload runs concurrently with a measurement.

Keep the VM size constant across historical comparisons: changing RAM changes V8
GC behavior. Spot reduces compute cost; interruption can consume a complete extra
attempt. Reduce repetitions only for smoke checks. Job limits and managed VM cleanup
bound idle compute cost independently of chat availability.

[Batch task timeouts and retries](https://docs.cloud.google.com/batch/docs/reference/rest/v1/projects.locations.jobs#TaskSpec)
control the attempt limits. [Batch VM images](https://docs.cloud.google.com/batch/docs/specify-vm-os-image)
can be pinned by version.

Heap snapshots are gzip-compressed after verification and measurement. Decompress
with `gunzip` before opening them in DevTools. `cache_lifecycle.json` expires only
`cache/` objects after 14 days. Raw inputs, profiles and results have no automatic
expiry; retain them for later analysis. The private bucket's storage cost continues
after Batch deletes the VM.
