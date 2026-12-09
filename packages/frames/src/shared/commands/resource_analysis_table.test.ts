import { expect, test } from 'vitest';
import type { ResourceAnalyzeResult } from '@noemata/frames-schema/commands/resource_analyze_spec.ts';
import { resourceAnalysisTable } from './resource_analysis_table.ts';

const ROLLUP = '@frames/@noemata/views/db_statements/acceleration.resources.json#statement_plans';
const COLUMN = '@frames/@opentelemetry/services/acceleration.resources.json#http_route';
const PAGE = { page: { frame_id: '@opentelemetry/services/checkout' } };
const WORKFLOW = { workflow: { ref: '@frames/@noemata/detectors.workflows.json#errors' } };

const cost = (executions: number, serverMs: number) => ({
  executions,
  read_rows: executions * 100,
  read_bytes: executions * 1000,
  server_ms: serverMs,
});

/** A rollup that answers one plan for a page, a workflow, and unassigned executions; a column answers no plan. */
const RESULT: ResourceAnalyzeResult = {
  declarations: [
    {
      ref: ROLLUP,
      kind: 'rollup',
      enabled: false,
      source: 'file',
      answered: [
        {
          plan: 'p1',
          ...cost(7, 70),
          consumers: [
            { consumer: WORKFLOW, ...cost(4, 40) },
            { consumer: PAGE, ...cost(2, 20) },
            { consumer: null, ...cost(1, 10) },
          ],
        },
      ],
      answered_totals: cost(7, 70),
      skipped: [],
    },
    {
      ref: COLUMN,
      kind: 'column',
      enabled: true,
      source: 'input',
      answered: [],
      answered_totals: cost(0, 0),
      skipped: [{ code: 'not_read', plans: 1 }],
    },
  ],
  consumers: [
    { consumer: WORKFLOW, totals: cost(5, 50), declarations: [{ ref: ROLLUP, ...cost(4, 40) }] },
    { consumer: PAGE, totals: cost(3, 30), declarations: [{ ref: ROLLUP, ...cost(2, 20) }] },
  ],
  not_analyzed: [],
  unbound_placeholder_plans: 0,
  levels_without_view_table: 0,
  totals: cost(9, 90),
};

test('converts the result to one row per declaration, answered plan, and consumer', () => {
  const declaration = (ref: string, name: string, path: string) => ({
    ResourceRef: ref,
    Name: name,
    Path: path,
    TotalExecutions: 9,
    TotalReadBytes: 9000,
    TotalServerMs: 90,
  });
  const rollup = {
    ...declaration(
      ROLLUP,
      'statement_plans',
      '@frames/@noemata/views/db_statements/acceleration.resources.json',
    ),
    Kind: 'rollup',
    Enabled: false,
    Source: 'file',
    Plan: 'p1',
  };
  expect(resourceAnalysisTable(RESULT).toRecords()).toEqual([
    {
      ...rollup,
      ConsumerKind: 'workflow',
      FrameId: null,
      WorkflowRef: '@frames/@noemata/detectors.workflows.json#errors',
      Executions: 4,
      ReadRows: 400,
      ReadBytes: 4000,
      ServerMs: 40,
      ConsumerExecutions: 5,
      ConsumerReadBytes: 5000,
      ConsumerServerMs: 50,
    },
    {
      ...rollup,
      ConsumerKind: 'page',
      FrameId: '@opentelemetry/services/checkout',
      WorkflowRef: null,
      Executions: 2,
      ReadRows: 200,
      ReadBytes: 2000,
      ServerMs: 20,
      ConsumerExecutions: 3,
      ConsumerReadBytes: 3000,
      ConsumerServerMs: 30,
    },
    {
      ...rollup,
      ConsumerKind: null,
      FrameId: null,
      WorkflowRef: null,
      Executions: 1,
      ReadRows: 100,
      ReadBytes: 1000,
      ServerMs: 10,
      ConsumerExecutions: null,
      ConsumerReadBytes: null,
      ConsumerServerMs: null,
    },
    {
      ...declaration(
        COLUMN,
        'http_route',
        '@frames/@opentelemetry/services/acceleration.resources.json',
      ),
      Kind: 'column',
      Enabled: true,
      Source: 'input',
      Plan: null,
      ConsumerKind: null,
      FrameId: null,
      WorkflowRef: null,
      Executions: null,
      ReadRows: null,
      ReadBytes: null,
      ServerMs: null,
      ConsumerExecutions: null,
      ConsumerReadBytes: null,
      ConsumerServerMs: null,
    },
  ]);
});

test('types the columns of a result without declarations as those of a result with them', () => {
  const schema = (result: ResourceAnalyzeResult) =>
    resourceAnalysisTable(result)
      .toArrow()
      .schema.fields.map(({ name, type }) => [name, JSON.stringify(type)]);
  expect(schema({ ...RESULT, declarations: [], consumers: [] })).toEqual(schema(RESULT));
});
