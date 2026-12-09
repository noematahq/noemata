import { describe, expect, test } from 'vitest';
import { trace } from '@opentelemetry/api';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import {
  disableNodeAccounting,
  enableNodeAccounting,
  NodeCounts,
} from '@noemata/sql/node_accounting.ts';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { Table } from '@noemata/table/table.ts';
import { q } from '@noemata/sql/query_node.ts';
import {
  NO_INSTALLED_RESOURCES,
  type InstalledResources,
} from '@noemata/db/resources/installed_resources.ts';
import {
  createMockDBEngine,
  createPreparingMockDBEngine,
  MOCK_COMPILER,
} from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { ViewCompiler } from '../../db/view_compiler.ts';
import { discovered, TEST_COMPILER_DRIVER, unroutedInstance } from '../../testing/compile_view.ts';
import { buildView, tableBinding } from '../../testing/view_fixtures.ts';
import { evaluateRunBothWays } from '../runtime/testing/evaluate_run_both_ways.ts';
import { WorkflowNode } from '../workflow_node.ts';
import { workflowInstanceOf } from '../../testing/workflow_instance.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { detectNode } from './detect_node.ts';
import { alertTestKey, configCause } from './alert_test_pipeline.ts';
import { ALERT_KEY_COLUMN } from './alert_state.ts';

/** The evaluation the threshold statement returns for one firing instance. */
const EVALUATION = Table.fromDocuments([
  {
    service: 'checkout',
    value: 2,
    [ALERT_KEY_COLUMN]: alertTestKey(['checkout']),
  },
]);

/** The `@expr/detect` node of a threshold detection with an alert. */
function thresholdDetection() {
  const workflow = WorkflowNode.of(
    {
      enabled: true,
      title: 'Threshold',
      schedule: false,
      execute: {
        threshold: {
          from: 'readings',
          value: 'value',
          group_by: 'service',
          alert: { levels: { warning: { above: 1 } } },
        },
      },
    } satisfies WorkflowDefinition,
    { ref: '@frames/wf.workflows.json#detector', contextDocuments: [] },
    TEST_NODE_HOST,
  );
  const { execute } = workflow.source;
  if (!('detect' in execute)) {
    throw new Error('expected a detection');
  }
  return detectNode({
    instance: workflowInstanceOf(workflow),
    detection: execute.detect,
    then: {},
  });
}

const engine = createMockDBEngine({ query: async () => EVALUATION });

/**
 * The resources a discovery reads for every table: a stored column over a
 * Map subscript and a ready rollup, which no compile reads.
 */
const INSTALLED: InstalledResources = {
  ...NO_INSTALLED_RESOURCES,
  columns: new Map([
    [
      "Attributes['host']",
      {
        name: '__host',
        expression: q.uncached.subscript(q.uncached.ident('Attributes'), q.uncached.string('host')),
        type: 'String',
        exact: true,
        substitutable: true,
        scoped: null,
        retired: false,
        owner: null,
        materialized: true,
      },
    ],
  ]),
  rollups: [
    {
      table: 'readings_1m__01234567',
      name: 'readings_1m',
      hash: '01234567',
      grainMs: 60_000,
      nullableColumns: new Set(),
      dimensions: [],
      measures: new Set(),
      from: null,
      ready: true,
      retired: false,
      covered: { fromMs: 0, toMs: Number.POSITIVE_INFINITY },
      retentionMs: null,
      definition: {
        timestamp: q.uncached.ident('Timestamp'),
        dimensions: [],
        where: [],
        states: [],
      },
      owner: { declaration: '@frames/readings.resources.json#readings', frame_id: 'readings' },
    },
  ],
};

/** A compiler whose discovery reads {@link INSTALLED} for every table. */
const INSTALLED_COMPILER = new ViewCompiler(
  TEST_COMPILER_DRIVER,
  discovered(() => INSTALLED),
);

describe('@expr/detect evaluation', () => {
  test('evaluate() gives the stream value with the same records and state, once per read', async () => {
    const { outcome, reads } = await evaluateRunBothWays({
      expression: thresholdDetection(),
      engine,
      serialize: (value) => (value as Table).numRows,
    });
    const [streamed, evaluated] = reads;
    expect({
      outcome,
      same: evaluated,
      batches: streamed!.emits.map((records) =>
        records.map((record) => ('eventName' in record ? record.eventName : record.name)),
      ),
      checkpoints: streamed!.persisted.length,
    }).toEqual({
      outcome: { value: 1 },
      same: streamed,
      batches: [
        ['noemata.detection.threshold'],
        ['noemata.alert.level'],
        ['noemata.threshold.value'],
      ],
      checkpoints: 1,
    });
  });

  test('prints only the statements that go to the database on a run', async () => {
    // A recording span prints the statement it records; a test file that ran before may leave a provider.
    trace.disable();
    const accounting = new NodeCounts();
    enableNodeAccounting(accounting);
    try {
      await evaluateRunBothWays({
        expression: thresholdDetection(),
        engine,
        serialize: (value) => (value as Table).numRows,
      });
      const counts = accounting.engine.take();
      const total = (bySource: Readonly<Record<string, number>>) =>
        Object.values(bySource).reduce((sum, count) => sum + count, 0);
      expect({
        prints: total(counts.prints.bySource),
        databaseRequests: total(counts.databaseRequests),
        neverToDatabase: counts.prints.neverToDatabase,
        inMemory: total(counts.compositions.first) > total(counts.databaseRequests),
      }).toEqual({
        // One run streams and one evaluates; each sends the evaluation to the database.
        prints: 2,
        databaseRequests: 2,
        // A step value stores its tables without their provenance, so no statement that
        // computed a table in memory is printed.
        neverToDatabase: 0,
        inMemory: true,
      });
    } finally {
      disableNodeAccounting();
    }
  });

  test('a steady occurrence reuses prepared statements in memory and for its database evaluation', async () => {
    // A recording span prints the statement it records; a test file that ran before may leave a provider.
    trace.disable();
    const preparing = createPreparingMockDBEngine(undefined, { query: async () => EVALUATION });
    // A host frame's view, whose interning table keeps the prepared statements.
    const view = unroutedInstance(buildView({}));
    const expression = thresholdDetection();
    const run = () =>
      evaluateRunBothWays({
        expression,
        engine: preparing,
        view,
        serialize: (value) => (value as Table).numRows,
      });
    const accounting = new NodeCounts();
    enableNodeAccounting(accounting);
    try {
      const first = await run();
      const preparedOnce = accounting.engine.take();
      // Two more occurrences, the stream's and evaluate()'s, which overlap.
      const steady = await run();
      const counts = accounting.engine.take();
      const nonZero = (bySource: Readonly<Record<string, number>>) =>
        Object.fromEntries(Object.entries(bySource).filter(([, count]) => count > 0));
      expect({
        outcomes: [first.outcome, steady.outcome],
        prepared: preparedOnce.compiles.prepared,
        compiles: nonZero(counts.compiles),
        compositions: {
          first: nonZero(counts.compositions.first),
          again: nonZero(counts.compositions.again),
        },
        prints: nonZero(counts.prints.bySource),
        databaseRequests: nonZero(counts.databaseRequests),
        inMemory: nonZero(counts.routes.accepted),
      }).toEqual({
        outcomes: [{ value: 1 }, { value: 1 }],
        // The first run prepares the evaluation, the transition, the two projections and the two
        // emit projections. The evaluation's text, printed on the first request, stays with its plan.
        prepared: 6,
        compiles: {},
        compositions: { first: {}, again: {} },
        prints: {},
        databaseRequests: { prepared: 2 },
        inMemory: { prepared: 10 },
      });
    } finally {
      disableNodeAccounting();
    }
  });

  test.each([
    ['', MOCK_COMPILER],
    [' over a table with an installed stored column and rollup', INSTALLED_COMPILER],
  ])(
    "a steady occurrence of an evaluation that reads a view table's window%s compiles, composes and prints nothing, and sends the window values of its occurrence",
    async (_label, compiler) => {
      trace.disable();
      const requests: QueryFragmentObject[] = [];
      const preparing = createPreparingMockDBEngine(compiler, {
        query: async (request) => {
          requests.push(typeof request === 'string' ? { sql: request } : request);
          return EVALUATION;
        },
      });
      const view = unroutedInstance(
        buildView({ tables: { readings: tableBinding({ timestamp: 'Timestamp' }) } }),
      );
      const expression = thresholdDetection();
      const run = () =>
        evaluateRunBothWays({
          expression,
          engine: preparing,
          view,
          serialize: (value) => (value as Table).numRows,
        });
      const accounting = new NodeCounts();
      enableNodeAccounting(accounting);
      try {
        await run();
        const preparedOnce = accounting.engine.take();
        const first = requests.length;
        const steady = await run();
        const counts = accounting.engine.take();
        const nonZero = (bySource: Readonly<Record<string, number>>) =>
          Object.fromEntries(Object.entries(bySource).filter(([, count]) => count > 0));
        // The evaluation reads the window bounds of the root level as parameters of the request.
        const windowValues = (request: QueryFragmentObject) =>
          Object.values(request.parameters ?? {}).filter((value) => typeof value === 'number');
        expect({
          outcome: steady.outcome,
          prepared: preparedOnce.compiles.prepared,
          compiles: nonZero(counts.compiles),
          compositions: {
            first: nonZero(counts.compositions.first),
            again: nonZero(counts.compositions.again),
          },
          prints: nonZero(counts.prints.bySource),
          databaseRequests: nonZero(counts.databaseRequests),
          sql: requests.slice(first).map((request) => request.sql === requests[0]!.sql),
          windows: requests.map((request) => windowValues(request).length),
        }).toEqual({
          outcome: { value: 1 },
          prepared: 6,
          compiles: {},
          compositions: { first: {}, again: {} },
          prints: {},
          databaseRequests: { prepared: 2 },
          sql: [true, true],
          windows: [2, 2, 2, 2],
        });
      } finally {
        disableNodeAccounting();
      }
    },
  );

  test('evaluate() fails like the stream without a schedule and emits nothing', async () => {
    const { outcome, reads } = await evaluateRunBothWays({
      expression: thresholdDetection(),
      engine,
      window: null,
    });
    expect({
      cause: 'error' in outcome ? configCause(outcome.error)?.message : null,
      reads,
    }).toEqual({
      cause: expect.stringContaining('requires a schedule'),
      reads: [
        { logs: [], emits: [], persisted: [] },
        { logs: [], emits: [], persisted: [] },
      ],
    });
  });
});
