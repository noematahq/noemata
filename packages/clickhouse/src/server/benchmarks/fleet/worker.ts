import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deserialize, serialize, writeHeapSnapshot } from 'node:v8';
import { createDBEngine } from '@noemata/frames/shared/db/create_db_engine.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeCounts,
} from '@noemata/sql/node_accounting.ts';
import { InstanceStatement } from '@noemata/frames/shared/db/instance_statement.ts';
import { PreparedStatement } from '@noemata/frames/shared/db/prepared_statement.ts';
import { SQLWorkerArena } from '@noemata/frames/shared/db/sql_worker_arena.ts';
import { sqlArenaOutsideBytes } from '@noemata/frames/shared/db/sql_arena_outside_bytes.ts';
import { astRegionBytes } from '@noemata/sql/ast/ast_region.ts';
import { SharedArena } from '@noemata/table/shared_arena.ts';
import { nativeWorkerBackend } from '@noemata/workers/native_worker_backend.ts';
import { WorkerPoolManager } from '@noemata/workers/worker_pool_manager.ts';
import { throwBulkErrors } from '@noemata/cwd/file_system';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { frameRuntime } from '@noemata/frames/shared/db/frame_runtime.ts';
import { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import { QuerySyntax } from '@noemata/sql/query_syntax.ts';
import { RecordingInternedMark } from '@noemata/sql/testing/recording_interned_mark.ts';
import { releasedEntriesHeld } from '@noemata/sql/testing/released_entries.ts';
import { workflowDetectionStep } from '@noemata/frames/shared/workflows/workflow_detection_step.ts';
import {
  ViewInstanceNode,
  type ViewInstanceBody,
} from '@noemata/frames/shared/view/model/view_instance_node.ts';
import { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import { WorkflowNode } from '@noemata/frames/shared/workflows/workflow_node.ts';
import {
  emptyParameterizedView,
  ParameterizedViewNode,
} from '@noemata/frames/shared/view/model/parameterized_view_node.ts';
import { ViewNode } from '@noemata/frames/shared/view/model/view_node.ts';
import {
  WorkflowRuntimeHost,
  type WorkflowHostRoutes,
} from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import { undisposedNodeHostCount } from '@noemata/std/node_host.ts';
import { unreleasedNodeHostLeaseCount } from '@noemata/std/node_host_entry.ts';
import type { WorkflowListing } from '@noemata/frames/shared/workflows/workflow_entry.ts';
import { withQueryKind } from '@noemata/workflows/server/executor/query_kind_engine.ts';
import {
  fromStateJSON,
  toStateJSON,
  type StepValueJSON,
} from '@noemata/workflows/server/store/step_value_json.ts';
import { createClickHouseInMemoryRuntime } from '../../../shared/db/create_clickhouse_in_memory_runtime.ts';
import {
  preloadScenarioModules,
  runOccurrence,
  scenarioWorkflow,
  type OccurrenceOutcome,
  type ScenarioState,
} from '../../workflows/detection_scenario.ts';
import { recordCatalog, replayCatalog, type RecordedCatalog } from '../catalog.ts';
import { EPOCH } from '../cases.ts';
import {
  database,
  driverFor,
  installRollups,
  logger,
  withRollupDeclarations,
} from '../database.ts';
import type { Response } from '../replay.ts';
import { INTERVAL_MS, startTime } from '../soak/config.ts';
import { occurrenceDriver, type Packet as ReplayPacket } from '../soak/replay.ts';
import { seed } from '../soak/seed.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../../shared/testing/clickhouse_test_view_dialect.ts';
import { AllocationMeter } from './allocation.ts';
import { takeCensus } from './census.ts';
import { breakDownClass, pathsAround } from './heap_attribution.ts';
import { HeapGraph, readHeapSnapshot } from './heap_snapshot.ts';
import { outcomeDigest, outcomeText } from './outcome.ts';
import { OwnerAccounting } from './owner_accounting.ts';
import { StatementKeys } from './statement_keys.ts';
import type { FleetOwnerCounts } from './owner_report.ts';
import { parseFleetConfig, soakConfig } from './config.ts';
import { fleetFiles } from './definitions.ts';
import { probeMemory } from './memory_probe.ts';
import { statementFamilies } from './statement_families.ts';
import {
  constructedDuring,
  type LoadedNodes,
  StatementRecording,
  writeStatementPages,
  type RecordedWorkflow,
} from './statement_pages.ts';
import {
  threadSummary,
  type FleetMark,
  type FleetMemory,
  type FleetRelease,
  type FleetResult,
  type TickResult,
} from './result.ts';

/**
 * Workflows per response packet. Replay reads one packet at a time, so a
 * small count does not load the responses of the whole recording.
 */
const CHUNK = 250;

/** The responses of one occurrence of {@link CHUNK} consecutive workflows, and each workflow's outcome digest. */
interface Packet {
  responses: Map<string, Response>;
  /** By workflow index within the chunk: the digest of the outcome and the sorted request fingerprints. */
  outcomes: string[];
}

const [action, directory, countText] = process.argv.slice(2);
assert((action === 'record' || action === 'measure') && directory && countText);
const record = action === 'record';
const count = Number(countText);
const heapSnapshotPath = process.env.FLEET_HEAP_SNAPSHOT ?? '';
/** The occurrence that `FLEET_PROFILE_TICK` profiles into `<FLEET_PROFILE_PREFIX>.cpuprofile`; `null` without a profile. */
const profileTick =
  process.env.FLEET_PROFILE_TICK === undefined ? null : Number(process.env.FLEET_PROFILE_TICK);
const profilePrefix = process.env.FLEET_PROFILE_PREFIX ?? 'workflow-fleet';
/** `FLEET_OUTCOME_DUMP` writes the outcome text of the workflows in `FLEET_OUTCOME_DUMP_WORKFLOWS`. */
const outcomeDump = process.env.FLEET_OUTCOME_DUMP ?? null;
const outcomeDumpWorkflows = new Set(
  (process.env.FLEET_OUTCOME_DUMP_WORKFLOWS ?? '0,1,2').split(',').map(Number),
);
/**
 * `FLEET_STATEMENT_PAGES` writes the statements of the first workflow of each
 * kind to that HTML file and its `-ast` sibling (`statement_pages.ts`).
 */
const statementPages = process.env.FLEET_STATEMENT_PAGES ?? null;
/**
 * `FLEET_NODE_COUNTS` writes the query node constructions, node cache lookups,
 * traversals, and rewrites of the occurrences to that JSON file.
 */
const nodeCountsPath = process.env.FLEET_NODE_COUNTS ?? null;
/**
 * `FLEET_OWNER_COUNTS` writes the node cache entries, the lookups by owner
 * bracket, and the prepared statements of every phase to that JSON file
 * (`OwnerAccountingReport`). The recorder holds every interned node, so leave
 * it unset when measuring memory.
 */
const ownerCountsPath = process.env.FLEET_OWNER_COUNTS ?? null;
/**
 * `FLEET_RETAIN_PLANS=1`, with `FLEET_NODE_COUNTS`, retains the untyped plan
 * of each statement key in the engine accounting (`EngineAccounting.retainPlans`),
 * so that the heap after the run measures what kept untyped plans would hold;
 * the node counts file then lists the retained plans.
 */
const retainPlans = process.env.FLEET_RETAIN_PLANS === '1';
/**
 * `FLEET_STATEMENT_KEYS=<file>`, with `FLEET_NODE_COUNTS`, writes which
 * workflows plan each statement key, its decoded tree and SQL text, and the
 * keys of each workflow's second occurrence to that JSON file
 * (`statement_keys.ts`).
 */
const statementKeysPath = process.env.FLEET_STATEMENT_KEYS ?? null;
/**
 * `FLEET_ASSERT_DISPOSAL=1` disposes the runtime host and the frame store
 * after the last occurrence and the measurements, and fails the run when a
 * heap snapshot then holds an instance node, an instance statement, a kept
 * compile or a resolved node, when an object outside the frame store reaches
 * the store's interning table, or when a node host or a lease was garbage
 * collected without disposal.
 */
const assertDisposal = process.env.FLEET_ASSERT_DISPOSAL === '1';
/**
 * `FLEET_MARK=1` marks the store's interning table after the last occurrence
 * (`FrameStore.markLiveOwners`), {@link MARK_RUNS} times, and adds the timings
 * and counts to the result. A mark deletes nothing.
 */
const measuresMark = process.env.FLEET_MARK === '1';
/**
 * The marks of a `FLEET_MARK` run, 7 unless `FLEET_MARK_RUNS` sets another
 * number. The first one runs on code that V8 has not optimized.
 */
const MARK_RUNS = Number(process.env.FLEET_MARK_RUNS ?? '7');
/**
 * `FLEET_RELEASE_AFTER=<n>` releases the store's interning table after
 * occurrence `n`, counted from 1 (`FrameStore.releaseInterned`). The run
 * fails when an object still holds a released entry after a forced
 * collection, and when an outcome of a later occurrence differs from the
 * recording. The result has the entries that the next occurrence stores.
 */
const releaseAfter =
  process.env.FLEET_RELEASE_AFTER === undefined ? null : Number(process.env.FLEET_RELEASE_AFTER);
/**
 * `FLEET_CHURN=<share>` updates the store after the last occurrence and the
 * measurements ({@link churn}): it releases the table, adds a workflows
 * file, removes that share of the workflows files, and replaces the frame
 * file of one host frame. The result has the table entries before and after
 * each step and the time of each update and of its release.
 */
const churnShare = process.env.FLEET_CHURN === undefined ? null : Number(process.env.FLEET_CHURN);
assert(
  churnShare === null || (churnShare > 0 && churnShare < 1),
  'FLEET_CHURN is a share between 0 and 1',
);
assert(
  nodeCountsPath === null || ownerCountsPath === null,
  'Set FLEET_NODE_COUNTS or FLEET_OWNER_COUNTS, not both',
);
const config = parseFleetConfig(await readFile(join(directory, 'config.json'), 'utf8'));
assert(Number.isInteger(count) && count > 0 && count <= config.workflows);
const packs = JSON.parse(await readFile(join(directory, 'packs.json'), 'utf8')) as Record<
  string,
  string
>;
assert(global.gc, 'Run with --expose-gc');
const gc = global.gc;

/** Three full collections with a macrotask between them, so finalizers and weak references settle. */
async function collect(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    gc();
  }
}

function memory(): FleetMemory {
  const { rss, heapTotal, heapUsed, external, arrayBuffers } = process.memoryUsage();
  return { rss, heapTotal, heapUsed, external, arrayBuffers, keptRegions: astRegionBytes(true) };
}

const loaded = memory();
const preparationStartedAt = performance.now();
const client = record ? await database() : null;
const { files, workflows } = fleetFiles(withRollupDeclarations(packs), config, count);
/** The nodes the definitions and views hold once they load, which {@link statementPages} marks. */
const loadedNodes: LoadedNodes = { definition: new Set(), view: new Set() };
const paths = [...new Set(workflows.map((workflow) => workflow.path))];
const ownerAccounting =
  ownerCountsPath === null
    ? null
    : new OwnerAccounting({ workflow: count, file: paths.length, view: paths.length });
if (ownerAccounting !== null) {
  enableNodeAccounting(ownerAccounting);
}
const fixture = await createFrameFixture(files);
const store = await constructedDuring(
  statementPages === null ? null : loadedNodes.definition,
  async () => fixture.store({ dialect: CLICKHOUSE_TEST_VIEW_DIALECT, schemaValidation: false }),
);
ownerAccounting?.phase('store');

/**
 * Loads the workflows files in one call. When owners are counted, it loads
 * them file by file, each under the bracket of its file.
 */
async function listWorkflows(): Promise<WorkflowListing> {
  if (ownerAccounting === null) {
    return store.listWorkflows(undefined, 'all', new Set(paths));
  }
  const listing: WorkflowListing = { entries: [], errors: new Map() };
  for (const [index, path] of paths.entries()) {
    const listed = await ownerAccounting.within('file', index, () =>
      store.listWorkflows(undefined, 'all', new Set([path])),
    );
    listing.entries.push(...listed.entries);
    for (const [file, fileErrors] of listed.errors) {
      listing.errors.set(file, fileErrors);
    }
  }
  return listing;
}

/** What the view instance of the frame that hosts the workflows file at `path` is built from. */
async function resolveView(path: string): Promise<readonly [string, ViewInstanceBody]> {
  return [path, await store.resolveHostRoute(path)];
}

/**
 * Resolves the host route of every workflows file at once. When owners are
 * counted, it resolves them one by one, each under the bracket of its file's
 * view.
 */
async function resolveViews(): Promise<(readonly [string, ViewInstanceBody])[]> {
  if (ownerAccounting === null) {
    return Promise.all(paths.map(resolveView));
  }
  const resolved: (readonly [string, ViewInstanceBody])[] = [];
  for (const [index, path] of paths.entries()) {
    resolved.push(await ownerAccounting.within('view', index, () => resolveView(path)));
  }
  return resolved;
}

const { entries, errors } = await constructedDuring(
  statementPages === null ? null : loadedNodes.definition,
  async () => {
    const listed = await listWorkflows();
    if (statementPages !== null) {
      // A definition node lowers its detection on the first read. Reading it
      // here makes the pages mark its nodes as the definition's.
      for (const { resolved } of listed.entries) {
        workflowDetectionStep(resolved.source);
      }
    }
    return listed;
  },
);
assert.equal(errors.size, 0, [...errors.values()].flat().join('\n'));
assert.equal(entries.length, count);
ownerAccounting?.phase('files');
const views = new Map<string, ViewInstanceBody>(
  await constructedDuring(statementPages === null ? null : loadedNodes.view, resolveViews),
);
ownerAccounting?.phase('views');
const entriesByKey = new Map(entries.map((entry) => [`${entry.path}#${entry.name}`, entry]));
/** The other workflows of a kind whose statements tell the shared nodes of the printed one. */
const STATEMENT_PAGE_PEERS = 8;
/**
 * The workflows whose statements {@link statementPages} prints: the first of
 * each kind, with up to {@link STATEMENT_PAGE_PEERS} later ones of the kind as
 * its peers.
 */
const printed: RecordedWorkflow[] = [];
const owners = workflows.map((workflow) => {
  const entry = entriesByKey.get(`${workflow.path}#${workflow.name}`);
  assert(entry, `No entry for ${workflow.path}#${workflow.name}`);
  let recording: StatementRecording | null = null;
  if (statementPages !== null) {
    const first = printed.find(({ kind }) => kind === workflow.kind);
    if (first === undefined) {
      recording = new StatementRecording();
      printed.push({ kind: workflow.kind, name: workflow.name, compiles: recording, peers: [] });
    } else if (first.peers.length < STATEMENT_PAGE_PEERS) {
      recording = new StatementRecording();
      first.peers.push(recording);
    }
  }
  return {
    workflow,
    entry,
    definition: scenarioWorkflow(workflow.name, entry.resolved),
    recording,
  };
});
/**
 * The store's workflow that each scenario workflow of a churn run was built
 * from, which {@link churnRoutes} reads. {@link churn} deletes the workflows
 * it removes. Empty in a run without churn.
 */
const storeWorkflows = new Map(
  churnShare === null
    ? []
    : owners.map(({ definition, entry }) => [definition, entry.resolved] as const),
);
let catalog: RecordedCatalog;
if (client) {
  await seed(client, soakConfig(config));
  catalog = recordCatalog(
    await installRollups(client, store, {
      fromMs: startTime(soakConfig(config)) - 26 * 3_600_000,
      toMs: EPOCH,
    }),
  );
  await writeFile(join(directory, 'catalog.bin'), serialize(catalog));
} else {
  catalog = deserialize(await readFile(join(directory, 'catalog.bin'))) as RecordedCatalog;
}
const transport = occurrenceDriver(await driverFor(client, replayCatalog(catalog)), record);
// `FLEET_SQL_WORKERS` threads run in-memory plans as an enabled server `sql`
// pool does; 0 runs them on the main thread, the server's default.
// `FLEET_ARENA_MIB` passes worker tables through a shared arena of that budget.
const sqlWorkers = Number(process.env.FLEET_SQL_WORKERS ?? '0');
const arenaBytes = Number(process.env.FLEET_ARENA_MIB ?? '0') * 2 ** 20;
const poolLifetime = new AbortController();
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
const pool =
  sqlWorkers > 0
    ? new WorkerPoolManager(
        {
          enabled: true,
          kinds: { sql: { max_threads: sqlWorkers, idle_timeout_ms: 5 * 60_000 } },
        },
        {
          backend: nativeWorkerBackend,
          signal: poolLifetime.signal,
          resources: (kind) => (kind === 'sql' ? (arena?.resources ?? null) : null),
        },
      )
    : null;
const baseEngine = createDBEngine(transport.driver, {
  logger,
  ...(pool !== null && {
    inMemory: createClickHouseInMemoryRuntime(pool, {
      filename: new URL('../../../../../frames/src/server/db/sql_worker.ts', import.meta.url),
      inlineBelowCells: 0,
      arena,
      signal: poolLifetime.signal,
    }),
  }),
});
// The node host of the view and workflow instances, as a server's scheduler
// creates one. The first lease on each host frame builds its view instance,
// so the occurrences build the workflow instances alone.
const host = new WorkflowRuntimeHost(baseEngine, churnShare === null ? store : churnRoutes());

/**
 * The store as the routes of the runtime host of a churn run. The host
 * leases the scenario workflows, which the store does not hold, so these
 * routes lease the store's workflow that each scenario workflow was built
 * from. The host then retires the instance of a workflow at the update that
 * removes it, and keeps the others, as a scheduler's host does.
 */
function churnRoutes(): WorkflowHostRoutes {
  const resolvedOf = (workflow: WorkflowNode): WorkflowNode =>
    storeWorkflows.get(workflow) ?? workflow;
  return {
    workflowHostFrameId: (path) => store.workflowHostFrameId(path),
    resolveHostRoute: (path) => store.resolveHostRoute(path),
    holdsHostRoute: (route) => store.holdsHostRoute(route),
    leaseView: (view) => store.leaseView(view),
    leaseWorkflow: (path, workflow) => store.leaseWorkflow(path, resolvedOf(workflow)),
    attachNodeHost: (attached) => store.attachNodeHost(attached),
  };
}
/**
 * Leases one workflow of each workflows file. A function, so that no frame
 * keeps a workflow node after it returned.
 */
async function leaseHostViews(): Promise<void> {
  for (const [index, path] of paths.entries()) {
    const { definition } = owners.find(({ workflow }) => workflow.path === path)!;
    const leaseView = async () => {
      using _lease = await host.lease(definition, path);
    };
    await (ownerAccounting === null
      ? leaseView()
      : ownerAccounting.within('view', index, leaseView));
  }
}
await leaseHostViews();
// Carried state goes to disk between occurrences, as the server's state files
// do, so the measured heap holds no workflow state.
const states = await mkdtemp(join(tmpdir(), 'noemata-fleet-states-'));
const statePath = (index: number) => join(states, `${index}.json`);

/** Writes a workflow's carried state in the workflow store's JSON encoding. */
async function writeState(index: number, state: ScenarioState): Promise<void> {
  await writeFile(
    statePath(index),
    JSON.stringify(state === null ? null : toStateJSON(state.entries)),
  );
}

async function readState(index: number): Promise<ScenarioState> {
  const json = JSON.parse(await readFile(statePath(index), 'utf8')) as Record<
    string,
    StepValueJSON
  > | null;
  return json === null ? null : { entries: fromStateJSON(json) };
}
await preloadScenarioModules();
ownerAccounting?.phase('modules');
await collect();
const prepared = memory();
const preparationMs = performance.now() - preparationStartedAt;
const ticks: TickResult[] = [];
const profiler = new Session();
profiler.connect();
let queries = 0;
let emittedRecords = 0;
let emittedMetrics = 0;
const releases: FleetRelease[] = [];
/** The release of {@link releaseAfter} and the table entries after it, until the next occurrence ended. */
let occurrenceRelease: { release: FleetRelease; entries: number } | null = null;
const statementKeys = statementKeysPath === null ? null : new StatementKeys();
const nodeCounts = nodeCountsPath === null ? null : new NodeCounts();
if (nodeCounts !== null) {
  nodeCounts.engine.retainPlans = retainPlans;
  if (statementKeys !== null) {
    nodeCounts.engine.statementObserver = statementKeys.observe;
  }
  enableNodeAccounting(nodeCounts);
}
try {
  for (let tick = 0; tick < config.occurrences; tick++) {
    const end = startTime(soakConfig(config)) + tick * INTERVAL_MS;
    const window = {
      from: new Date(end - INTERVAL_MS).toISOString(),
      to: new Date(end).toISOString(),
      interval_ms: INTERVAL_MS,
    };
    // The first occurrence also makes the acquisitions a workflow keeps; the
    // last one makes only those of every later run.
    ownerAccounting?.sampleSites(tick === 0 || tick === config.occurrences - 1);
    if (tick === profileTick) {
      await profiler.post('Profiler.enable');
      await profiler.post('Profiler.setSamplingInterval', { interval: 250 });
      await profiler.post('Profiler.start');
    }
    const startedAt = performance.now();
    const cpu = process.threadCpuUsage();
    const processCpu = process.cpuUsage();
    const occurrenceAllocation = new AllocationMeter();
    let runBytes = 0;
    let slices = 0;
    let packet: Packet | null = null;
    for (const owner of owners) {
      // A run reads the workflow from its owner, which releases it for the disposal assertion.
      const { workflow, recording } = owner;
      if (recording !== null) {
        recording.tick = tick;
      }
      const chunk = Math.floor(workflow.index / CHUNK);
      const packetPath = join(directory, `tick-${tick}-${chunk}.bin`);
      if (workflow.index % CHUNK === 0) {
        packet = record
          ? { responses: new Map(), outcomes: [] }
          : (deserialize(await readFile(packetPath)) as Packet);
      }
      assert(packet);
      const replayPacket: ReplayPacket = { responses: packet.responses, requests: [], outcome: '' };
      const state = tick === 0 ? null : await readState(workflow.index);
      const requests: string[] = [];
      const runAllocation = new AllocationMeter();
      const run = (): Promise<OccurrenceOutcome> =>
        transport.active.run({ packet: replayPacket, requests }, async () => {
          using lifetime = new DisposableStack();
          const engine = withQueryKind(
            recording === null ? baseEngine : recording.engine(baseEngine),
            'workflow',
            lifetime,
          );
          const created = await frameRuntime(
            engine,
            lifetime.use(await host.lease(owner.definition, workflow.path)).instance,
          );
          // Wait for the occurrence before disposing its lifetime.
          return await runOccurrence({
            runtime: created,
            runId: `${workflow.name}-${tick}`,
            window,
            state,
          });
        });
      statementKeys?.enter(workflow.index, workflow.kind, tick);
      const result =
        ownerAccounting === null
          ? await run()
          : await ownerAccounting.within('workflow', workflow.index, run);
      statementKeys?.leave();
      runBytes += runAllocation.stop().bytes;
      requests.sort();
      queries += requests.length;
      slices += result.slices;
      emittedRecords += result.records.length;
      emittedMetrics += result.metrics.length;
      const outcome: string = outcomeDigest(result, requests);
      if (outcomeDump !== null && outcomeDumpWorkflows.has(workflow.index)) {
        await writeFile(
          `${outcomeDump}.${tick}.${workflow.index}.json`,
          JSON.stringify({ text: outcomeText(result), requests }),
        );
      }
      if (record) {
        packet.outcomes.push(outcome);
      } else {
        assert.equal(
          outcome,
          packet.outcomes[workflow.index % CHUNK],
          `Outcome ${tick}/${workflow.name}`,
        );
      }
      await writeState(workflow.index, result.state);
      if (record && (workflow.index % CHUNK === CHUNK - 1 || workflow.index === count - 1)) {
        await writeFile(packetPath, serialize(packet));
      }
      if ((workflow.index + 1) % 1000 === 0) {
        process.stderr.write(
          `${action} ${count}: occurrence ${tick + 1}/${config.occurrences}, ${workflow.index + 1} workflows, ${((performance.now() - startedAt) / 1000).toFixed(0)} s; heap ${(process.memoryUsage().heapUsed / 2 ** 20).toFixed(0)} MiB\n`,
        );
      }
    }
    const wallMs = performance.now() - startedAt;
    const elapsed = process.threadCpuUsage(cpu);
    const processElapsed = process.cpuUsage(processCpu);
    const allocation = occurrenceAllocation.stop();
    if (tick === profileTick) {
      const { profile } = await profiler.post('Profiler.stop');
      await writeFile(`${profilePrefix}.cpuprofile`, JSON.stringify(profile));
    }
    packet = null;
    const collectStartedAt = performance.now();
    await collect();
    ticks.push({
      wallMs,
      mainThreadCpuMs: (elapsed.user + elapsed.system) / 1000,
      processCpuMs: (processElapsed.user + processElapsed.system) / 1000,
      collectMs: performance.now() - collectStartedAt,
      allocation,
      runAllocatedBytes: runBytes,
      slices,
      memory: memory(),
      internedEntries: store.interning.size,
      openStatements: store.interning.openStatements,
    });
    if (occurrenceRelease !== null) {
      occurrenceRelease.release.storedByNextOccurrence =
        store.interning.size - occurrenceRelease.entries;
      occurrenceRelease = null;
    }
    if (releaseAfter === tick + 1) {
      const release = await releaseStep(`release after occurrence ${tick + 1}`, () => {
        store.releaseInterned();
      });
      occurrenceRelease = { release, entries: store.interning.size };
    }
    ownerAccounting?.phase(`occurrence ${tick + 1}`);
  }
  if (ownerAccounting !== null && ownerCountsPath !== null) {
    disableNodeAccounting();
    const report: FleetOwnerCounts = {
      workflows: count,
      hostFrames: new Set(paths.map((path) => store.workflowHostFrameId(path))).size,
      ...ownerAccounting.owners(),
    };
    await writeFile(ownerCountsPath, `${JSON.stringify(report)}\n`);
  }
  if (nodeCounts !== null && nodeCountsPath !== null) {
    disableNodeAccounting();
    if (statementKeys !== null && statementKeysPath !== null) {
      await statementKeys.write(statementKeysPath);
    }
    await writeFile(
      nodeCountsPath,
      `${JSON.stringify({ ...nodeCounts.counts(), retained: nodeCounts.engine.retainedPlans() }, null, 2)}\n`,
    );
  }
  if (statementPages !== null) {
    await writeStatementPages(statementPages, printed, loadedNodes);
  }
  await collect();
  const final = memory();
  const detail = process.env.FLEET_MEMORY_DETAIL === '1';
  const probed = await probeMemory(sqlWorkers, {
    snapshots: detail ? (process.env.FLEET_MEMORY_SNAPSHOTS ?? null) : null,
    programs: true,
    processMap: detail,
  });
  const memoryDetail = detail ? probed : null;
  const statements = statementFamilies(store);
  const mark = measuresMark ? measureMark() : null;
  const censusStartedAt = performance.now();
  const session = new Session();
  session.connect();
  const census = await takeCensus(session, process.env.FLEET_CENSUS === '1');
  session.disconnect();
  const censusMs = performance.now() - censusStartedAt;
  if (heapSnapshotPath !== '') {
    writeHeapSnapshot(heapSnapshotPath);
  }
  const result: FleetResult = {
    action,
    workflows: count,
    occurrences: config.occurrences,
    kinds: Object.fromEntries(
      Object.entries(Object.groupBy(workflows, (workflow) => workflow.kind)).map(([kind, list]) => [
        kind,
        list?.length ?? 0,
      ]),
    ),
    files: paths.length,
    viewCompilations: new Set(
      Array.from(views.values(), (view) => view.invocation.parameterized.view),
    ).size,
    queries,
    emittedRecords,
    emittedMetrics,
    loaded,
    prepared,
    ticks,
    final,
    preparationMs,
    census,
    censusMs,
    sqlWorkers,
    arenaMiB: arenaBytes / 2 ** 20,
    arena:
      arena === null
        ? null
        : {
            arena: arena.arena.stats(),
            publications: arena.publications.stats(),
            tasks: arena.stats(),
          },
    heapSnapshot: heapSnapshotPath === '' ? null : heapSnapshotPath,
    threads: probed.threads.map(threadSummary),
    statements,
    memoryDetail,
    mark,
    releases,
  };
  if (churnShare !== null) {
    await churn(churnShare);
  }
  if (assertDisposal) {
    await assertHostDisposal();
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
} finally {
  profiler.disconnect();
  await rm(states, { recursive: true, force: true });
  poolLifetime.abort();
  await pool?.destroy();
  arena?.dispose();
  host[Symbol.dispose]();
  store.dispose();
  transport.active.disable();
  await client?.close();
}

/**
 * Marks the store's interning table {@link MARK_RUNS} times while every
 * workflow is active and no run is in flight. The counts are those of the
 * one more mark, a recording mark, which also records the values it could
 * not enter.
 */
function measureMark(): FleetMark {
  const durationsMs: number[] = [];
  const cpuMs: number[] = [];
  for (let run = 0; run < MARK_RUNS; run++) {
    const startedAt = performance.now();
    const cpu = process.threadCpuUsage();
    store.markLiveOwners(store.interning.mark());
    const { user, system } = process.threadCpuUsage(cpu);
    durationsMs.push(performance.now() - startedAt);
    cpuMs.push((user + system) / 1000);
  }
  const counted = new RecordingInternedMark(store.interning);
  store.markLiveOwners(counted);
  return {
    durationsMs,
    cpuMs,
    holders: counted.holders,
    references: counted.references,
    entries: store.interning.size,
    unreached: store.interning.unreached(counted),
    unentered: counted.unenteredCounts,
  };
}

/**
 * Runs `step`, which releases the store's interning table or updates the
 * store, and adds its {@link FleetRelease} to {@link releases}. Fails when a
 * recording mark before the step meets a value it cannot enter, and when an
 * object holds an entry that the step released after a forced collection:
 * the mark of the release then missed a live owner.
 */
async function releaseStep(name: string, step: () => void | Promise<void>): Promise<FleetRelease> {
  const before = new RecordingInternedMark(store.interning);
  store.markLiveOwners(before);
  assert.deepEqual(before.unenteredCounts, {}, `${name}: the mark entered none of these values`);
  const entries = store.interning.size;
  let stepMs = 0;
  const held: Record<string, number> = {};
  const heldEntries = await releasedEntriesHeld(
    store.interning,
    async () => {
      const startedAt = performance.now();
      await step();
      stepMs = performance.now() - startedAt;
    },
    collect,
  );
  for (const entry of heldEntries) {
    const kind = entry instanceof QuerySyntax ? `syntax:${entry.position}` : entry.kind;
    held[kind] = (held[kind] ?? 0) + 1;
  }
  const release: FleetRelease = {
    step: name,
    stepMs,
    // The store is the only owner of a mark in this process.
    marked: !before.latest,
    entries,
    released: entries - store.interning.size,
    held,
    storedByNextOccurrence: null,
  };
  releases.push(release);
  assert.deepEqual(held, {}, `${name}: an object holds released entries`);
  return release;
}

/**
 * The store updates of a `FLEET_CHURN` run, each as a {@link releaseStep}:
 * a release of the entries that no owner holds after the occurrences, an
 * update that adds a workflows file and disposes nothing, an update that
 * removes `share` of the workflows files, and an update that replaces the
 * frame file of the first host frame. The benchmark drops its own references
 * to the workflows and the view of a step before it runs the step.
 */
async function churn(share: number): Promise<void> {
  const { signal } = poolLifetime;
  entriesByKey.clear();
  entries.length = 0;
  await releaseStep('release after the occurrences', () => {
    store.releaseInterned();
  });
  const first = paths[0]!;
  const directory = first.slice(0, first.lastIndexOf('/'));
  await releaseStep('update: add a workflows file', () =>
    fixture.write(`${directory}/added.workflows.json`, { workflows: {} }),
  );
  const removed = new Set(paths.slice(-Math.max(1, Math.round(paths.length * share))));
  const removedWorkflows = owners.filter(({ workflow }) => removed.has(workflow.path)).length;
  for (let index = owners.length - 1; index >= 0; index--) {
    const owner = owners[index]!;
    if (removed.has(owner.workflow.path)) {
      owners.splice(index, 1);
      storeWorkflows.delete(owner.definition);
      Object.assign(owner, { entry: null, definition: null });
    }
  }
  for (const path of removed) {
    views.delete(path);
  }
  await releaseStep(
    `update: remove ${removed.size} of ${paths.length} workflows files (${removedWorkflows} workflows)`,
    async () => {
      throwBulkErrors(
        await fixture.directory.mutate(
          [...removed].map((path) => ({ delete: { path, condition: { always: {} } } })),
          signal,
        ),
      );
    },
  );
  const framePath = `${directory}/index.frame.json`;
  const frame = JSON.parse(files[framePath]!) as Record<string, unknown>;
  views.clear();
  await releaseStep('update: replace the frame file of one host frame', () =>
    fixture.write(framePath, { ...frame, title: 'Replaced host frame' }),
  );
}

/**
 * Disposes the runtime host and then the frame store, and fails when a heap
 * snapshot then holds a view instance, a workflow instance, an instance
 * statement, a prepared statement, a view node, a workflow node or a parameterized
 * view other than the two of the process host, or when a node host or a
 * lease was garbage collected without disposal. It also fails when the
 * store's interning table is reachable without passing through a
 * `FrameStore` object: the worker still references the disposed store, and
 * the store's table must leave with it. The process table and the table of
 * the scenario fixtures are module constants and stay. The failure names the
 * holders of every such object in the snapshot.
 */
async function assertHostDisposal(): Promise<void> {
  host[Symbol.dispose]();
  store.dispose();
  // The benchmark's own references to resolved nodes. The module's frame keeps
  // the owner it iterated last, so each owner releases its nodes.
  views.clear();
  entriesByKey.clear();
  storeWorkflows.clear();
  entries.length = 0;
  for (const owner of owners.splice(0)) {
    Object.assign(owner, { entry: null, definition: null });
  }
  // The process host owns the empty view and its lowered view, which no code disposes.
  emptyParameterizedView().lower();
  await collect();
  const snapshots = await mkdtemp(join(tmpdir(), 'noemata-fleet-disposal-'));
  try {
    const graph = new HeapGraph(
      await readHeapSnapshot(writeHeapSnapshot(join(snapshots, 'disposed.heapsnapshot'))),
    );
    const instances = (type: { name: string }) => graph.objectsNamed(new Set([type.name])).count;
    const holders = (type: { name: string }) =>
      Object.fromEntries(breakDownClass(graph, type.name).holders);
    const tablesOutsideStores = pathsAround(graph, QueryInterningTable.name, FrameStore.name);
    assert.deepEqual(
      {
        viewInstances: instances(ViewInstanceNode),
        workflowInstances: instances(WorkflowInstanceNode),
        instanceStatements: instances(InstanceStatement),
        preparedStatements: instances(PreparedStatement),
        viewNodes: instances(ViewNode),
        parameterizedViews: instances(ParameterizedViewNode),
        workflowNodes: instances(WorkflowNode),
        interningTables: instances(QueryInterningTable),
        interningTablesOutsideStores: tablesOutsideStores.length,
        undisposedNodeHosts: undisposedNodeHostCount(),
        unreleasedLeases: unreleasedNodeHostLeaseCount(),
      },
      {
        viewInstances: 0,
        workflowInstances: 0,
        instanceStatements: 0,
        preparedStatements: 0,
        viewNodes: 0,
        parameterizedViews: 2,
        workflowNodes: 0,
        // The process table, the table of the scenario fixtures (`testInterning`)
        // and the table of the disposed store, which the worker still references.
        interningTables: 3,
        // The first two: no object outside the store reaches the store's table.
        interningTablesOutsideStores: 2,
        undisposedNodeHosts: 0,
        unreleasedLeases: 0,
      },
      `The disposed runtime host and frame store left nodes, prepared statements, hosts or leases behind. Holders: ${JSON.stringify(
        {
          viewInstance: holders(ViewInstanceNode),
          workflowInstance: holders(WorkflowInstanceNode),
          statement: holders(InstanceStatement),
          prepared: holders(PreparedStatement),
          viewNode: holders(ViewNode),
          parameterizedView: holders(ParameterizedViewNode),
          workflowNode: holders(WorkflowNode),
          interningTablesOutsideStores: tablesOutsideStores,
        },
      )}`,
    );
  } finally {
    await rm(snapshots, { recursive: true, force: true });
  }
}
