import { describe, expect, test } from 'vitest';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import type { FrameResolver } from '../../../../db/frame_resolver.ts';
import type { WorkflowEntry } from '../../../../workflows/workflow_entry.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderUnwrappedAndSettle } from '../../testing/create_test_engine.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';
import { workflowCatalogs, workflowEntry, workflowRunsTable } from './workflows_fixtures.ts';

const definition: WorkflowDefinition = {
  enabled: true,
  title: 'API errors',
  schedule: { every: '5m' },
  execute: { steps: [{ '@expr/literal': 1 }] },
};

const entries: WorkflowEntry[] = [
  workflowEntry(
    '@frames/@noemata/detectors.workflows.json',
    'server_api_errors',
    '@noemata',
    definition,
  ),
  workflowEntry(
    '@frames/@noemata/client/detectors.workflows.json',
    'slow_renders',
    '@noemata/client',
    {
      ...definition,
      title: 'Slow renders',
    },
  ),
  workflowEntry('@frames/@opentelemetry/detectors.workflows.json', 'error_rate', '@opentelemetry', {
    ...definition,
    title: 'Error rate',
  }),
];

const runs = workflowRunsTable([
  {
    WorkflowRef: entries[0]!.ref,
    RunCount: 12,
    FailureCount: 1,
    LastRunAt: new Date('2026-09-09T12:05:00Z'),
    LastOutcome: 'completed',
    LastError: null,
    LastRunDurationMs: 850,
    LastPhaseMs: 90_000,
    RunDurationP95: 1200,
  },
]);

async function render(input: Record<string, unknown>) {
  const document = documentFromDefinition(
    pageDocumentKind,
    { title: 'Test', page: { '@block/text': { text: 'x' } } },
    { path: '@frames/@noemata/index.page.json' },
  );
  const queries: string[] = [];
  const runtime = createMockFrameRuntime({
    document,
    engine: {
      query: async (query) => {
        queries.push(JSON.stringify(query));
        return runs;
      },
    },
  });
  const resolver: FrameResolver = {
    ...frameRuntimeResolver(runtime),
    catalogs: workflowCatalogs(entries),
  };
  const engine = await createTestEngine(undefined, undefined, undefined, runtime, resolver);
  const snapshot = await renderUnwrappedAndSettle(
    engine,
    block({
      '@block/context': {
        extend: { [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 0, end: 1000 } } },
        '@block/workflows': input,
      },
    }),
  );
  engine.dispose();
  return { snapshot, queries };
}

function cells(root: SnapshotNode): string[][] {
  const children = root.props!.children as { rows: Array<Record<string, SnapshotNode>> };
  return children.rows.map((row) =>
    Object.values(row).map((cell) => String((cell.props as { text?: unknown }).text ?? '')),
  );
}

function headers(root: SnapshotNode): string[] {
  const children = root.props!.children as { header: SnapshotNode[] };
  return children.header.map((cell) => String((cell.props as { text?: unknown }).text ?? ''));
}

describe('@block/workflows', () => {
  test('lists the frame’s workflows with their run history joined in', async () => {
    const { snapshot, queries } = await render({});
    expect(snapshot.errorCount).toBe(0);
    expect(headers(snapshot.root!)).toEqual([
      'Workflow',
      'Kind',
      'Schedule',
      'Enabled',
      'Last run',
      'Outcome',
      'Runs',
      'Failures',
      'Duration',
    ]);
    const rows = cells(snapshot.root!);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.slice(0, 4)).toEqual(['API errors', 'pipeline', 'every 5m', 'true']);
    expect(rows[0]!.slice(5)).toEqual(['completed', '12', '1', '850ms']);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('workflow_runs');
  });

  test('subtree adds the frames beneath; all adds the frame column', async () => {
    const subtree = await render({ scope: 'subtree' });
    expect(cells(subtree.snapshot.root!).map((row) => row[0])).toEqual([
      'Slow renders',
      'API errors',
    ]);

    const all = await render({ scope: 'all' });
    expect(headers(all.snapshot.root!)[1]).toBe('Frame');
    expect(cells(all.snapshot.root!).map((row) => row.slice(0, 2))).toEqual([
      ['Slow renders', '@noemata/client'],
      ['API errors', '@noemata'],
      ['Error rate', '@opentelemetry'],
    ]);
  });

  test('columns override the default set and may name any row field', async () => {
    const { snapshot } = await render({
      columns: [
        { title: 'Ref', value: 'Ref' },
        { title: 'Stateful', value: 'Stateful' },
      ],
    });
    expect(headers(snapshot.root!)).toEqual(['Ref', 'Stateful']);
    expect(cells(snapshot.root!)).toEqual([
      ['@frames/@noemata/detectors.workflows.json#server_api_errors', 'false'],
    ]);
  });
});
