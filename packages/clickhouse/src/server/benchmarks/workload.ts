import assert from 'node:assert/strict';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { createDBEngine } from '@noemata/frames/shared/db/create_db_engine.ts';
import { frameRuntime } from '@noemata/frames/shared/db/frame_runtime.ts';
import { withQueryKind } from '@noemata/workflows/server/executor/query_kind_engine.ts';
import { WorkflowRuntimeHost } from '@noemata/frames/shared/workflows/runtime/workflow_runtime_host.ts';
import { runFrame } from '@noemata/frames/shared/runner/run_frame.ts';
import { createMemoryStateEnvironment } from '@noemata/frames/shared/blocks/runtime/state/memory_state_environment.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import {
  runOccurrence,
  scenarioDefinition,
  type ScenarioState,
} from '../workflows/detection_scenario.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../shared/testing/clickhouse_test_view_dialect.ts';
import { recordCatalog, replayCatalog, type RecordedCatalog } from './catalog.ts';
import { EPOCH, OCCURRENCES, ROUTES, occurrenceEnd, type Workload } from './cases.ts';
import { database, driverFor, installRollups, logger, withRollupDeclarations } from './database.ts';
import {
  ResponseReplay,
  fingerprint,
  outcomeFingerprint,
  pageValues,
  type Response,
} from './replay.ts';
import { collectGarbage, measure, type Measurement, type MeasurementMode } from './measurement.ts';

export interface Recording {
  responses: Map<string, Response>;
  installed: RecordedCatalog;
  outcomes: string[];
  requests: string[][];
}
/** The workflows file whose host frame the workflow occurrences run on. */
const WORKFLOWS_PATH = '@frames/benchmark/detectors.workflows.json';
const common = { from: 'traces', where: "ServiceName != ''", group_by: 'ServiceName' };
const DETECTORS: Record<string, WorkflowExecute> = {
  burn: {
    burn_rate: { ...common, sli: 'EntryAvailability', objective: 99.9, window: '1d', alert: true },
  },
  threshold: {
    threshold: {
      ...common,
      value: 'EntryErrorRate',
      alert: {
        levels: { warning: { enter: { above: 0.05 }, leave: { below: 0.03 } } },
      },
    },
  },
  changes: { changes: { ...common, value: 'EntryRequestCount', window: '2h', kinds: ['step'] } },
};
export async function runWorkload(
  workload: Workload,
  packs: Record<string, string>,
  recording: Recording,
  record: boolean,
  mode: MeasurementMode,
  rows: Measurement[],
  afterOccurrence: ((index: number) => void) | null,
) {
  const files = workload.resources === 'raw' ? packs : withRollupDeclarations(packs);
  const client = record ? await database() : null;
  // Installation happens in the recording process; replay begins with catalog facts only.
  if (client && workload.resources !== 'raw') {
    const store = await createMemoryFrameStore(files, {
      dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
      schemaValidation: false,
    });
    try {
      recording.installed = recordCatalog(await installRollups(client, store));
    } finally {
      store.dispose();
    }
  }
  const replay = new ResponseReplay(recording.responses, record);
  await collectGarbage();
  const heapBefore = process.memoryUsage().heapUsed;
  const prepared = await measure('prepare', mode, rows, async () => {
    const store = await createMemoryFrameStore(files, {
      dialect: CLICKHOUSE_TEST_VIEW_DIALECT,
      schemaValidation: false,
    });
    const engine = createDBEngine(
      replay.wrap(await driverFor(client, replayCatalog(recording.installed))),
      {
        logger,
        cache: { max: 1, ttl: 0 },
      },
    );
    return { store, engine };
  });
  const { store, engine } = prepared;
  let state: ScenarioState = null;
  const queryCounts: number[] = [];
  const heapCheckpoints: { occurrence: number; heapBytes: number }[] = [];
  if (mode === 'allocations') {
    heapCheckpoints.push({ occurrence: -1, heapBytes: heapBefore });
  }
  const verify = (index: number, output: unknown) => {
    const outcome = outcomeFingerprint(output);
    const requests = replay.requests.splice(0).sort();
    queryCounts.push(requests.length);
    if (record) {
      recording.outcomes.push(outcome);
      recording.requests.push(requests);
    } else {
      assert.equal(outcome, recording.outcomes[index], `Outcome ${index}`);
      assert.deepEqual(requests, recording.requests[index], `Requests ${index}`);
    }
  };
  try {
    if ('page' in workload) {
      const result = await measure('page.first', mode, rows, () =>
        runFrame({
          frameStore: store,
          dbEngine: engine,
          routeId: ROUTES[workload.page],
          stateEnvironment: createMemoryStateEnvironment({
            url: {
              from: new Date(EPOCH - 3600000).toISOString(),
              to: new Date(EPOCH).toISOString(),
            },
          }),
          commands: null,
          triggers: false,
          roundTimerange: true,
        }),
      );
      assert(result.settled, JSON.stringify(result.pendingNodes));
      assert.deepEqual(result.errors, []);
      assert.deepEqual(result.unhandledErrors, []);
      assert.equal(result.snapshot.errorCount, 0);
      verify(0, pageValues(result.snapshot.root));
    } else {
      using host = new WorkflowRuntimeHost(engine, store);
      const definition = scenarioDefinition(workload.workflow, DETECTORS[workload.workflow]!);
      // The first lease builds the view instance of the host frame.
      await measure('workflow.view', mode, rows, async () => {
        using _lease = await host.lease(definition, WORKFLOWS_PATH);
      });
      for (let index = 0; index < OCCURRENCES; index++) {
        const result = await measure(`workflow.${index}`, mode, rows, async () => {
          using lease = await host.lease(definition, WORKFLOWS_PATH);
          // The occurrence's lifetime, as the workflow executor gives it to its engine: a plan
          // keeps its composed statement until the run ends.
          using lifetime = new DisposableStack();
          const runtime = await frameRuntime(
            withQueryKind(engine, 'workflow', lifetime),
            lease.instance,
          );
          const end = occurrenceEnd(workload.resources, index);
          // Wait for the occurrence before disposing its lifetime.
          return await runOccurrence({
            runtime,
            runId: `${workload.workflow}-${index}`,
            state,
            window: {
              from: new Date(end - 60000).toISOString(),
              to: new Date(end).toISOString(),
              interval_ms: 60000,
            },
          });
        });
        state = result.state;
        verify(index, result);
        afterOccurrence?.(index);
        if (mode === 'allocations' && [0, 11, 23].includes(index)) {
          await collectGarbage();
          heapCheckpoints.push({ occurrence: index, heapBytes: process.memoryUsage().heapUsed });
        }
      }
    }
    assert(
      queryCounts.some((count) => count > 0),
      'Workload issued no database queries',
    );
    const targets = [...recording.installed.values()].flatMap((rollups) =>
      rollups.map((rollup) => rollup.table),
    );
    const routed = new Set(
      [...recording.responses.keys()]
        .filter((key) => targets.some((target) => key.includes(target)))
        .map(fingerprint),
    );
    const rollupRequests = recording.requests.map(
      (requests) => requests.filter((request) => routed.has(request)).length,
    );
    if (
      'workflow' in workload &&
      (workload.resources === 'rollup' || workload.resources === 'coverage')
    ) {
      assert(
        rollupRequests.some((count) => count > 0),
        'Expected rollup use',
      );
      if (workload.resources === 'coverage') {
        assert(
          rollupRequests.at(-1)! < rollupRequests[0]!,
          'Expected coverage exhaustion to change routing',
        );
      }
    }
    await collectGarbage();
    return {
      rollupRequests,
      queryCounts,
      heapCheckpoints,
      retainedHeapBytes: process.memoryUsage().heapUsed - heapBefore,
      outcome: fingerprint(recording.outcomes),
      requestSet: fingerprint(recording.requests),
    };
  } finally {
    store.dispose();
    await client?.close();
  }
}
