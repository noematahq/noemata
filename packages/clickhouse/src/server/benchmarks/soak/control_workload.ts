import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { createDBEngine } from '@noemata/frames/shared/db/create_db_engine.ts';
import { withQueryKind } from '@noemata/workflows/server/executor/query_kind_engine.ts';
import { frameRuntime } from '@noemata/frames/shared/db/frame_runtime.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import { runFrame } from '@noemata/frames/shared/runner/run_frame.ts';
import { createMemoryStateEnvironment } from '@noemata/frames/shared/blocks/runtime/state/memory_state_environment.ts';
import {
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
import { EPOCH, ROUTES } from '../cases.ts';
import { pageValues } from '../replay.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../../shared/testing/clickhouse_test_view_dialect.ts';
import { digestOutcome, occurrenceDriver, type Packet } from './replay.ts';
import { seed } from './seed.ts';
import {
  CONTROL_WORKFLOW_NAME,
  CONTROL_WORKFLOW_PATH,
  type ControlConfig,
} from './control_config.ts';

/** Executes startup controls with the same imports, retaining application owners through idle capture. */
export async function runControl({
  action,
  directory,
  control,
  step,
  observeLive,
}: {
  action: 'record' | 'measure';
  directory: string;
  control: ControlConfig;
  step: <T>(phase: string, work: () => Promise<T>) => Promise<T>;
  observeLive: () => Promise<void>;
}) {
  const record = action === 'record';
  const verification = createHash('sha256');
  let queries = 0;
  let occurrences = 0;
  let pageLoads = 0;
  let emittedRecords = 0;
  let emittedMetrics = 0;
  const counts = () => ({
    queries,
    occurrences,
    pageLoads,
    emittedRecords,
    emittedMetrics,
    verification: verification.digest('hex'),
  });
  if (control.name === 'modules') {
    await observeLive();
    return { ...counts(), enabledWorkflows: 0, workflowViewPrepared: false };
  }
  const activeWorkflow = control.name.startsWith('workflow-');
  const execute =
    control.name === 'workflow-once' ||
    control.name === 'workflow-ten' ||
    control.name.startsWith('pages-');
  const client = record && execute ? await database() : null;
  const files = withRollupDeclarations(
    JSON.parse(await readFile(join(directory, 'packs.json'), 'utf8')) as Record<string, string>,
  );
  const store = await step('documents', () =>
    createMemoryFrameStore(files, {
      dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
      schemaValidation: false,
    }),
  );
  try {
    const enabled =
      activeWorkflow || control.name === 'catalog-disabled'
        ? await step('workflow-list', async () => {
            const { entries, errors } = await store.listWorkflows(undefined, 'all');
            assert.equal(errors.size, 0);
            return entries.filter(({ resolved }) => resolved.definition.enabled);
          })
        : [];
    assert.equal(enabled.length, activeWorkflow ? 1 : 0);
    let catalog: RecordedCatalog;
    if (record) {
      catalog = new Map();
      if (client) {
        await seed(client, { ticks: 12, services: 16, concurrency: 1 });
        catalog = recordCatalog(await installRollups(client, store));
      }
      await writeFile(join(directory, 'catalog.bin'), serialize(catalog));
    } else {
      catalog = deserialize(await readFile(join(directory, 'catalog.bin')));
    }
    const transport = occurrenceDriver(
      await driverFor(client, replayCatalog(catalog)),
      record,
      false,
      activeWorkflow ? ['workflow'] : ['panel', 'schema'],
    );
    const baseEngine = await step('engine', async () =>
      createDBEngine(transport.driver, { logger }),
    );
    const engine = activeWorkflow ? withQueryKind(baseEngine, 'workflow', null) : baseEngine;
    let state: ScenarioState = null;
    using host = new WorkflowRuntimeHost(baseEngine, store);
    const definition =
      enabled[0] === undefined
        ? null
        : scenarioDefinition(CONTROL_WORKFLOW_NAME, enabled[0].resolved.definition.execute);
    if (definition !== null) {
      // The first lease builds the view instance of the host frame.
      await step('workflow-prepare', async () => {
        using _lease = await host.lease(definition, CONTROL_WORKFLOW_PATH);
      });
    }
    const operationCounts: { phase: string; queries: number }[] = [];
    async function operation(phase: string, work: () => Promise<unknown>) {
      await step(phase, async () => {
        const path = join(directory, `${phase}.bin`);
        const packet: Packet = record
          ? { responses: new Map(), requests: [], outcome: '' }
          : deserialize(await readFile(path));
        const requests: string[] = [];
        const output = await transport.active.run({ packet, requests }, work);
        const outcome = digestOutcome(output);
        requests.sort();
        if (record) {
          packet.requests = requests;
          packet.outcome = outcome;
          await writeFile(path, serialize(packet));
        } else {
          assert.deepEqual(requests, packet.requests, phase);
          assert.equal(outcome, packet.outcome, phase);
        }
        operationCounts.push({ phase, queries: requests.length });
        queries += requests.length;
        verification.update(outcome);
      });
    }
    try {
      const runs = control.name === 'workflow-ten' ? 10 : control.name === 'workflow-once' ? 1 : 0;
      for (let index = 0; index < runs; index++) {
        await operation(`workflow-${index + 1}`, async () => {
          assert(definition);
          using lease = await host.lease(definition, CONTROL_WORKFLOW_PATH);
          const runtime = await frameRuntime(engine, lease.instance);
          const end = EPOCH - 3_600_000 + index * 300_000;
          const result = await runOccurrence({
            runtime,
            runId: `startup-${index}`,
            state,
            window: {
              from: new Date(end - 300_000).toISOString(),
              to: new Date(end).toISOString(),
              interval_ms: 300_000,
            },
          });
          state = result.state;
          emittedRecords += result.records.length;
          emittedMetrics += result.metrics.length;
          occurrences++;
          return result;
        });
      }
      const routes =
        control.name === 'pages-three'
          ? [ROUTES.services, ROUTES.overview, ROUTES.hosts]
          : control.name === 'pages-once'
            ? [ROUTES.services]
            : [];
      for (const [index, routeId] of routes.entries()) {
        await operation(`page-${index + 1}`, async () => {
          const result = await runFrame({
            frameStore: store,
            dbEngine: engine,
            routeId,
            stateEnvironment: createMemoryStateEnvironment({
              url: {
                from: new Date(EPOCH - 3_600_000).toISOString(),
                to: new Date(EPOCH).toISOString(),
              },
            }),
            commands: null,
            triggers: false,
            roundTimerange: true,
          });
          assert(result.settled, JSON.stringify(result.pendingNodes));
          assert.deepEqual(result.errors, []);
          assert.deepEqual(result.unhandledErrors, []);
          assert.equal(result.snapshot.errorCount, 0);
          pageLoads++;
          return pageValues(result.snapshot.root);
        });
      }
      if (execute) {
        assert(queries > 0);
      }
      await observeLive();
      // Inspect owners after collection to keep the engine, view and workflow state reachable.
      return {
        ...counts(),
        enabledWorkflows: enabled.length,
        workflowViewPrepared: definition !== null,
        operationCounts,
        retained: {
          engineKeys: Object.keys(engine),
          tables:
            definition === null
              ? 0
              : ((await store.resolveHostRoute(CONTROL_WORKFLOW_PATH)).invocation.parameterized.view
                  ?.relations.size ?? 0),
          stateHash: digestOutcome(state),
        },
      };
    } finally {
      transport.active.disable();
    }
  } finally {
    store.dispose();
    await client?.close();
  }
}
