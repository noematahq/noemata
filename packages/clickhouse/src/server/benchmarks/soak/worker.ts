import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cpus, release } from 'node:os';
import { deserialize, serialize } from 'node:v8';
import { setTimeout as delay } from 'node:timers/promises';
import { Session } from 'node:inspector/promises';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { withQueryKind } from '@noemata/workflows/server/executor/query_kind_engine.ts';
import { createDBEngine } from '@noemata/frames/shared/db/create_db_engine.ts';
import { SQLWorkerArena } from '@noemata/frames/shared/db/sql_worker_arena.ts';
import { sqlArenaOutsideBytes } from '@noemata/frames/shared/db/sql_arena_outside_bytes.ts';
import { astRegionBytes } from '@noemata/sql/ast/ast_region.ts';
import { boundPlanBufferBytes } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import type {
  WorkerPoolBackend,
  WorkerBackendServerOptions,
} from '@noemata/workers/worker_pool_backend.ts';
import { createWorkflowEventEmitter } from '@noemata/workflows/server/emit/workflow_event_emitter.ts';
import { createTelemetryWorker } from '@noemata/workflows/server/emit/create_telemetry_worker.ts';
import { frameRuntime, type FrameRuntime } from '@noemata/frames/shared/db/frame_runtime.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import type { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import { mapConcurrent } from '@noemata/std/map_concurrent.ts';
import type { EngineCounts } from '@noemata/sql/engine/engine_accounting.ts';
import { enableNodeAccounting, NodeCounts } from '@noemata/sql/node_accounting.ts';
import type { ArenaPublicationsStats } from '@noemata/table/arena_publications.ts';
import { createClickHouseInMemoryRuntime } from '../../../shared/db/create_clickhouse_in_memory_runtime.ts';
import {
  preloadScenarioModules,
  runOccurrence,
  scenarioDefinition,
  type ScenarioState,
} from '../../workflows/detection_scenario.ts';
import {
  database,
  driverFor,
  installRollups,
  logger,
  withRollupDeclarations,
} from '../database.ts';
import { recordCatalog, replayCatalog, type RecordedCatalog } from '../catalog.ts';
import { EPOCH } from '../cases.ts';
import type { Response } from '../replay.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../../shared/testing/clickhouse_test_view_dialect.ts';
import { formatEngineCounts } from '../engine_report.ts';
import { scenarioOwners, INTERVAL_MS, startTime, windowCount, type SoakConfig } from './config.ts';
import { digestOutcome, occurrenceDriver, type Packet } from './replay.ts';
import { seed } from './seed.ts';
import { summarizeAllocations } from './allocation.ts';
import type { BufferSnapshot, WorkerBufferSample } from './buffer_accounting.ts';

const [action, directory] = process.argv.slice(2);
assert(
  (action === 'record' || action === 'measure' || action === 'empty' || action === 'rebind') &&
    directory,
);
const record = action === 'record';
const empty = action === 'empty';
const rebind = action === 'rebind';
const config = JSON.parse(await readFile(join(directory, 'config.json'), 'utf8')) as SoakConfig;
const files = withRollupDeclarations(
  JSON.parse(await readFile(join(directory, 'packs.json'), 'utf8')) as Record<string, string>,
);
const donor = rebind
  ? (JSON.parse(
      await readFile(join(process.env.SOAK_EMPTY_SOURCE!, 'config.json'), 'utf8'),
    ) as SoakConfig)
  : null;
if (donor) {
  assert(config.matrix?.timeline === 'global');
  assert.equal(scenarioOwners(donor).length, 1);
  assert.equal(windowCount(donor), windowCount(config));
  assert.equal(donor.services, config.services);
  assert.deepEqual(donor.matrix?.detectors, config.matrix.detectors);
}
const donorOwner = donor ? scenarioOwners(donor)[0]!.id : null;
const memory = () => ({ ...process.memoryUsage(), maxRSS: process.resourceUsage().maxRSS * 1024 });
const loaded = memory();
const diagnostics = process.env.SOAK_DIAGNOSTICS_PATH
  ? await import('./diagnostics.ts').then(({ createDiagnostics }) =>
      createDiagnostics(
        process.env.SOAK_DIAGNOSTICS_PATH!,
        process.env.SOAK_HEAP_SNAPSHOTS === '1',
      ),
    )
  : null;
/**
 * `SOAK_ENGINE_COUNTS=<file>` counts the in-memory statement work
 * (`EngineAccounting`) of the first tick and of the later ticks, and writes the
 * counts to that JSON file and their tables per occurrence to `<file>.md`. The
 * counts slow the run, so take no timings with it.
 */
const engineCountsPath = process.env.SOAK_ENGINE_COUNTS || null;
const nodeCounts = engineCountsPath === null ? null : new NodeCounts();
if (nodeCounts !== null) {
  enableNodeAccounting(nodeCounts);
}
let firstTickEngine: EngineCounts | null = null;
const profiler = process.env.SOAK_PROFILE === '1' ? new Session() : null;
if (profiler) {
  profiler.connect();
  await profiler.post('HeapProfiler.startSampling', {
    samplingInterval: Number(process.env.SOAK_SAMPLING_INTERVAL ?? 16777216),
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
}
/**
 * Writes the engine counts of the first tick (`first`) and of the later ticks
 * (`later`) of `owners` owners to `path`, and their tables per occurrence to
 * `<path>.md`.
 */
async function writeEngineCounts(
  path: string,
  first: EngineCounts,
  later: EngineCounts,
  owners: number,
): Promise<void> {
  const laterOccurrences = (config.ticks - 1) * owners;
  await writeFile(path, `${JSON.stringify({ owners, ticks: config.ticks, first, later })}\n`);
  await writeFile(
    `${path}.md`,
    `${formatEngineCounts([
      { label: `tick 1, per occurrence (${owners})`, counts: first, per: owners },
      {
        label: `ticks 2–${config.ticks}, per occurrence (${laterOccurrences})`,
        counts: later,
        per: laterOccurrences,
      },
    ])}\n`,
  );
}

/** Pins per copy of a table into the arena; `null` before the first copy. */
function pinsPerPublish({
  pins,
  publications,
  evictions,
  releases,
  adopted,
}: ArenaPublicationsStats): number | null {
  // Each copy is live, evicted, or released. An adopted result block is none of the copies.
  const publishes = publications + evictions + releases - adopted;
  return publishes === 0 ? null : pins / publishes;
}

/** The arena counters of a soak result. */
function arenaResult(arena: SQLWorkerArena, budgetBytes: number, retainPublications: boolean) {
  const { waits, waitMs, maxWaitMs, spilledBytes, copiedBytes } = arena.stats();
  const publications = arena.publications.stats();
  return {
    budgetBytes,
    retainPublications,
    arena: arena.arena.stats(),
    publications,
    pinsPerPublish: pinsPerPublish(publications),
    waits,
    waitMs: { total: waitMs, max: maxWaitMs },
    spilledBytes,
    copiedBytes,
    // The bytes that the budget covers outside the segments, at the end of the run, and the peak the arena read.
    outsideBytes: {
      keptRegions: astRegionBytes(true),
      runRegions: astRegionBytes(false),
      boundPlans: boundPlanBufferBytes(),
      peak: arena.arena.stats().peakOutsideBytes,
    },
  };
}

/** Request and record counts returned by the OTLP sink. */
interface SinkCounts {
  logRequests: number;
  metricRequests: number;
  logRecords: number;
  metricPoints: number;
}

/** Starts the OTLP sink in a separate process and returns its URL and controls. */
async function startOTLPSink() {
  const child = spawn(process.execPath, [new URL('./otlp_sink.ts', import.meta.url).pathname], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const [chunk] = (await once(child.stdout, 'data')) as [Buffer];
  const url = `http://127.0.0.1:${chunk.toString().trim()}`;
  return {
    url,
    counts: async (): Promise<SinkCounts> =>
      (await (await fetch(`${url}/counts`)).json()) as SinkCounts,
    close: async () => {
      child.kill('SIGTERM');
      await once(child, 'exit');
    },
  };
}

async function run() {
  const poolLifetime = new AbortController();
  const client = record ? await database() : null;
  const store = await createMemoryFrameStore(files, {
    dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
    schemaValidation: false,
  });
  const configuredOwners = scenarioOwners(config);
  const paths = [...new Set(configuredOwners.map((owner) => owner.path))];
  const { entries, errors } = await store.listWorkflows(undefined, 'all', new Set(paths));
  assert.equal(errors.size, 0);
  assert.equal(entries.length, configuredOwners.length);
  const views = new Map(
    await Promise.all(
      paths.map(async (path) => {
        const view = await store.resolveHostRoute(path);
        return [path, view] as const;
      }),
    ),
  );
  let catalog: RecordedCatalog;
  if (client) {
    await seed(client, config);
    catalog = recordCatalog(
      await installRollups(client, store, {
        fromMs: startTime(config) - 26 * 3600000,
        toMs: EPOCH,
      }),
    );
    await writeFile(join(directory, 'catalog.bin'), serialize(catalog));
  } else {
    catalog = deserialize(await readFile(join(directory, 'catalog.bin')));
  }
  const transport = occurrenceDriver(
    await driverFor(client, replayCatalog(catalog)),
    record,
    empty,
  );
  // `SOAK_SQL_WORKERS` threads run in-memory plans as the server's `sql` pool
  // does; 0 runs them on the main thread.
  const sqlWorkers = Number(process.env.SOAK_SQL_WORKERS ?? '0');
  // `SOAK_ARENA_MIB` passes worker tables through a shared arena of that
  // budget; 0 uses no arena.
  const arenaBytes = Number(process.env.SOAK_ARENA_MIB ?? '0') * 2 ** 20;
  // `SOAK_IDLE_WORKER=1` starts the pool's workers when the SQL task
  // registers, and runs every plan on the main thread.
  const idleWorker = process.env.SOAK_IDLE_WORKER === '1';
  assert(!idleWorker || sqlWorkers > 0, 'SOAK_IDLE_WORKER requires SOAK_SQL_WORKERS');
  const arena =
    sqlWorkers > 0 && arenaBytes > 0
      ? new SQLWorkerArena(
          new SharedArena({
            budgetBytes: arenaBytes,
            segmentBytes: arenaBytes,
            minBlockBytes: 1024,
            outsideBytes: sqlArenaOutsideBytes,
          }),
        )
      : null;
  // `SOAK_TELEMETRY` sends each occurrence's emit batches through the server's
  // workflow event emitter to an OTLP sink in another process: `inline`
  // delivers on the main thread, `worker` on one telemetry worker. The default,
  // `none`, materializes the batches on the main thread for verification.
  const telemetry = process.env.SOAK_TELEMETRY ?? 'none';
  assert(telemetry === 'none' || telemetry === 'inline' || telemetry === 'worker');
  const sink = telemetry === 'none' ? null : await startOTLPSink();
  // `SOAK_WORKER_YOUNG_MIB` sets `max_young_generation_size_mb` for every
  // worker kind; empty leaves V8's default.
  const workerYoungMiB = process.env.SOAK_WORKER_YOUNG_MIB
    ? Number(process.env.SOAK_WORKER_YOUNG_MIB)
    : null;
  const heapLimits =
    workerYoungMiB === null ? {} : { max_young_generation_size_mb: workerYoungMiB };
  /** The cumulative CPU milliseconds of each worker thread at its latest sample. */
  const threadCPU = new Map<number, { kind: string; cpuMs: number }>();
  const backend: WorkerPoolBackend<WorkerBackendServerOptions> = (options) =>
    nativeWorkerBackend({
      ...options,
      onThreadStats: (sample) => {
        threadCPU.set(sample.threadId, {
          kind: sample.kind,
          cpuMs: (sample.cpu.user + sample.cpu.system) / 1000,
        });
        options.onThreadStats(sample);
      },
    });
  const pool =
    sqlWorkers > 0 || telemetry === 'worker'
      ? new WorkerPoolManager(
          {
            enabled: true,
            kinds: {
              ...(sqlWorkers > 0 && {
                sql: {
                  max_threads: sqlWorkers,
                  ...(idleWorker && { min_threads: sqlWorkers }),
                  idle_timeout_ms: 5 * 60_000,
                  ...heapLimits,
                },
              }),
              // The server keeps one telemetry thread.
              ...(telemetry === 'worker' && {
                telemetry: { min_threads: 1, max_threads: 1, ...heapLimits },
              }),
            },
          },
          {
            backend,
            signal: poolLifetime.signal,
            resources: (kind) => (kind === 'sql' ? (arena?.resources ?? null) : null),
          },
        )
      : null;
  const baseEngine = createDBEngine(transport.driver, {
    logger,
    ...(pool !== null &&
      sqlWorkers > 0 && {
        inMemory: createClickHouseInMemoryRuntime(pool, {
          filename: new URL('../../../../../frames/src/server/db/sql_worker.ts', import.meta.url),
          inlineBelowCells: idleWorker ? Infinity : 0,
          arena,
          signal: poolLifetime.signal,
        }),
      }),
  });
  // `SOAK_RETAIN_PUBLICATIONS=1` keeps input tables' arena blocks until
  // eviction; otherwise each occurrence releases its own when it ends, as the
  // workflow executor does.
  const retainPublications = process.env.SOAK_RETAIN_PUBLICATIONS === '1';
  const retainingEngine = withQueryKind(baseEngine, 'workflow', null);
  // The node host of the view and workflow instances, as a server's scheduler creates one.
  const host = new WorkflowRuntimeHost(baseEngine, store);
  const emitter =
    sink === null
      ? null
      : createWorkflowEventEmitter({
          upstream: sink.url,
          resourceAttributes: { 'service.name': 'noemata-soak' },
          logger,
          signal: poolLifetime.signal,
          ...(telemetry === 'worker' && {
            worker: createTelemetryWorker(pool!, {
              filename: new URL(
                '../../../../../workflows/src/server/emit/telemetry_worker.ts',
                import.meta.url,
              ),
            }),
          }),
        });
  const owners = configuredOwners.map(({ id, offset, path }, index) => {
    const entry = entries.find((entry) => entry.name === id && entry.path === path);
    assert(entry);
    return {
      entry,
      offset,
      id,
      index,
      path,
      definition: scenarioDefinition(id, entry.resolved.definition.execute),
    };
  });
  const runtimes = new Map<string, FrameRuntime<WorkflowInstanceNode>>();
  const reuseRuntime = process.env.SOAK_VARIANT === 'runtime';
  const states = new Map<string, ScenarioState>();
  const checkpoints: { occurrences: number; memory: ReturnType<typeof memory> }[] = [];
  if (!record && process.platform === 'linux') {
    assert.doesNotMatch(
      await readFile('/proc/self/maps', 'utf8'),
      /libchdb\.so|chdb_node\.node/,
      'Replay must not load the recording database library',
    );
  }
  await preloadScenarioModules();
  const prepared = memory();
  await diagnostics?.capture('prepared');
  let peakRSS = prepared.rss;
  // Set by `--import buffer_accounting_register.ts`; null for an ordinary measurement.
  const buffers = globalThis.soakBuffers ?? null;
  let peakArrayBuffers = 0;
  let buffersAtPeakRSS: BufferSnapshot | null = null;
  let workersAtPeakRSS: WorkerBufferSample[] = [];
  const bufferCheckpoints: {
    occurrences: number;
    rss: number;
    before: BufferSnapshot;
    collected: BufferSnapshot | null;
    workers: WorkerBufferSample[];
  }[] = [];
  const timer = setInterval(() => {
    const rss = process.memoryUsage.rss();
    if (buffers !== null) {
      const sample = buffers.snapshot();
      peakArrayBuffers = Math.max(peakArrayBuffers, sample.arrayBuffers);
      if (rss > peakRSS) {
        buffersAtPeakRSS = sample;
        workersAtPeakRSS = buffers.workers();
      }
    }
    peakRSS = Math.max(peakRSS, rss);
  }, 50);
  timer.unref();
  // `SOAK_PACING_MS` is the minimum time between occurrence starts; 0 starts
  // each occurrence as soon as a concurrency slot is free.
  const pacingMs = Number(process.env.SOAK_PACING_MS ?? '0');
  let lastStart: number | null = null;
  let nextStart = Promise.resolve();
  const pace = (): Promise<void> => {
    nextStart = nextStart.then(async () => {
      if (lastStart !== null) {
        const wait = pacingMs - (performance.now() - lastStart);
        if (wait > 0) {
          await delay(wait);
        }
      }
      lastStart = performance.now();
    });
    return nextStart;
  };
  const verification = createHash('sha256');
  let completedOccurrences = 0;
  const totalOccurrences = config.ticks * owners.length;
  let queries = 0;
  let emittedRecords = 0;
  let emittedMetrics = 0;
  // `SOAK_WARMUP_TICKS` excludes the first ticks from CPU and wall time when
  // positive, including module loading, worker startup, and initial compilation.
  const warmupTicks = Number(process.env.SOAK_WARMUP_TICKS ?? '0');
  assert(Number.isInteger(warmupTicks) && warmupTicks >= 0 && warmupTicks < config.ticks);
  let startedAt = performance.now();
  let cpu = process.cpuUsage();
  let mainThreadCPU = process.threadCpuUsage();
  let threadBaseline = new Map<number, number>();
  try {
    for (let tick = 0; tick < config.ticks; tick++) {
      if (tick === warmupTicks && tick > 0) {
        await emitter?.flush();
        startedAt = performance.now();
        cpu = process.cpuUsage();
        mainThreadCPU = process.threadCpuUsage();
        threadBaseline = new Map([...threadCPU].map(([id, { cpuMs }]) => [id, cpuMs]));
      }
      const recordedResponses = new Map<string, Response>();
      const outcomes = await mapConcurrent(
        owners,
        config.concurrency,
        async ({ offset, id, index, path: workflowsPath, definition }) => {
          if (pacingMs > 0) {
            await pace();
          }
          const windowIndex =
            config.matrix?.timeline === 'global' ? tick * owners.length + index : tick;
          const path = join(directory!, `${tick}-${id}.bin`);
          const packet: Packet = record
            ? {
                responses: config.matrix ? recordedResponses : new Map(),
                requests: [],
                outcome: '',
              }
            : deserialize(
                await readFile(
                  rebind
                    ? join(process.env.SOAK_EMPTY_SOURCE!, `${windowIndex}-${donorOwner}.bin`)
                    : empty
                      ? join(process.env.SOAK_EMPTY_SOURCE!, `${tick}-${id}.bin`)
                      : path,
                ),
              );
          const requests: string[] = [];
          const occurrence = () =>
            transport.active.run({ packet, requests }, async () => {
              using lifetime = new DisposableStack();
              const engine =
                retainPublications || reuseRuntime
                  ? retainingEngine
                  : withQueryKind(baseEngine, 'workflow', lifetime);
              const created =
                runtimes.get(id) ??
                (await frameRuntime(
                  engine,
                  lifetime.use(await host.lease(definition, workflowsPath)).instance,
                ));
              if (reuseRuntime) {
                runtimes.set(id, created);
              }
              const end = startTime(config) + windowIndex * INTERVAL_MS + offset;
              // Wait for the occurrence before disposing its lifetime.
              return await runOccurrence({
                runtime: created,
                runId: `${id}-${tick}`,
                state: states.get(id) ?? null,
                ...(emitter !== null && { emit: emitter.emit }),
                window: {
                  from: new Date(end - INTERVAL_MS).toISOString(),
                  to: new Date(end).toISOString(),
                  interval_ms: INTERVAL_MS,
                },
              });
            });
          const result = await (buffers === null ? occurrence() : buffers.occurrence(occurrence));
          states.set(id, result.state);
          const outcome = digestOutcome(result);
          requests.sort();
          assert(requests.length > 0, `No remote queries for ${id}`);
          queries += requests.length;
          emittedRecords += result.records.length;
          emittedMetrics += result.metrics.length;
          if (record || empty || rebind) {
            if (empty || rebind) {
              assert.deepEqual(requests, packet.requests, `Derived requests ${tick}/${id}`);
            }
            packet.requests = requests;
            packet.outcome = outcome;
            await writeFile(path, serialize(packet));
          } else {
            // Delivered batches leave no records in the outcome; the sink's
            // counts verify them after the run.
            if (sink === null) {
              assert.equal(outcome, packet.outcome, `Outcome ${tick}/${id}`);
            }
            assert.deepEqual(requests, packet.requests, `Requests ${tick}/${id}`);
          }
          completedOccurrences++;
          if (completedOccurrences % 100 === 0 || completedOccurrences === totalOccurrences) {
            const point = memory();
            peakRSS = Math.max(peakRSS, point.rss);
            checkpoints.push({ occurrences: completedOccurrences, memory: point });
            if (buffers !== null) {
              const occurrences = completedOccurrences;
              const before = buffers.snapshot();
              bufferCheckpoints.push({
                occurrences,
                rss: point.rss,
                before,
                collected: buffers.mode === 'floor' ? await buffers.collect() : null,
                workers: buffers.workers(),
              });
            }
            if (completedOccurrences % 1000 === 0 || completedOccurrences === totalOccurrences) {
              process.stderr.write(
                `${action} ${completedOccurrences}/${totalOccurrences} occurrences; RSS ${(point.rss / 2 ** 20).toFixed(0)} MiB\n`,
              );
            }
          }
          if (diagnostics && completedOccurrences === 100) {
            await diagnostics.capture('warmed');
          }
          return outcome;
        },
      );
      verification.update(outcomes.join(''));
      if (tick === 0 && nodeCounts !== null) {
        firstTickEngine = nodeCounts.engine.take();
      }
      if (diagnostics && tick === Math.floor(config.ticks * 0.75) - 1) {
        await diagnostics.capture('covered');
      }
    }
    if (idleWorker && arena !== null) {
      assert.equal(arena.publications.stats().pins, 0, 'An idle worker receives no tasks');
      assert.equal(arena.arena.stats().liveBlocks, 0, 'An idle worker holds no arena memory');
    }
    // Delivery of the last batches belongs to the measured occurrences.
    await emitter?.flush();
    if (nodeCounts !== null && engineCountsPath !== null && firstTickEngine !== null) {
      await writeEngineCounts(
        engineCountsPath,
        firstTickEngine,
        nodeCounts.engine.take(),
        owners.length,
      );
    }
    const elapsed = process.cpuUsage(cpu);
    const mainThreadElapsed = process.threadCpuUsage(mainThreadCPU);
    const wallMs = performance.now() - startedAt;
    // Workers report updated CPU samples at most once a second after a task.
    await delay(1_500);
    const workerCpuMs: Record<string, number> = {};
    for (const [id, { kind, cpuMs }] of threadCPU) {
      workerCpuMs[kind] = (workerCpuMs[kind] ?? 0) + cpuMs - (threadBaseline.get(id) ?? 0);
    }
    const delivered = sink === null ? null : await sink.counts();
    if (delivered !== null) {
      emittedRecords = delivered.logRecords;
      emittedMetrics = delivered.metricPoints;
    }
    const result = {
      config,
      node: process.version,
      platform: process.platform,
      architecture: process.arch,
      kernel: release(),
      cpu: cpus()[0]?.model,
      occurrences: config.ticks * owners.length,
      measuredOccurrences: (config.ticks - warmupTicks) * owners.length,
      warmupTicks,
      pacingMs,
      sqlWorkers,
      workerYoungMiB,
      idleWorker,
      telemetry,
      cpuMs: (elapsed.user + elapsed.system) / 1000,
      mainThreadCpuMs: (mainThreadElapsed.user + mainThreadElapsed.system) / 1000,
      workerCpuMs,
      delivered,
      wallMs,
      prepared,
      peakRSS,
      final: memory(),
      checkpoints,
      verification: verification.digest('hex'),
      queries,
      emittedRecords,
      emittedMetrics,
      buffers:
        buffers === null
          ? null
          : {
              mode: buffers.mode,
              pacingMs,
              final: buffers.snapshot(),
              peakArrayBuffers,
              atPeakRSS: buffersAtPeakRSS,
              workersAtPeakRSS,
              checkpoints: bufferCheckpoints,
              workers: buffers.workers(),
            },
      arena: arena === null ? null : arenaResult(arena, arenaBytes, retainPublications),
    };
    await diagnostics?.capture('completed');
    await diagnostics?.collect('owners-live');
    // Read snapshots after collection so every owner remains live during the capture.
    return {
      ...result,
      viewCompilations: new Set(
        Array.from(views.values(), (view) => view.invocation.parameterized.view),
      ).size,
    };
  } finally {
    clearInterval(timer);
    await emitter?.close();
    await sink?.close();
    poolLifetime.abort();
    await pool?.destroy();
    arena?.dispose();
    states.clear();
    runtimes.clear();
    host[Symbol.dispose]();
    store.dispose();
    transport.active.disable();
    await client?.close();
  }
}
const result = await run();
await diagnostics?.collect('released');
await diagnostics?.reduceMemory();
await diagnostics?.close();
let allocations: ReturnType<typeof summarizeAllocations> | null = null;
if (profiler) {
  const { profile } = await profiler.post('HeapProfiler.stopSampling');
  allocations = summarizeAllocations(profile);
  await writeFile(process.env.SOAK_PROFILE_PATH!, JSON.stringify(profile));
  profiler.disconnect();
}
assert(global.gc);
for (let i = 0; i < 3; i++) {
  await new Promise<void>((resolve) => setImmediate(resolve));
  global.gc();
}
process.stdout.write(`${JSON.stringify({ ...result, loaded, released: memory(), allocations })}\n`);
