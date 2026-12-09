import { useMemo } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import type { BlockWorkflowsInput } from '@noemata/frames-schema/blocks/nodes/blocks/workflows/workflows_schema.ts';
import { pageDocumentKind } from '@noemata/frames/shared/document/page_document_kind.ts';
import type { FrameResolver } from '@noemata/frames/shared/db/frame_resolver.ts';
import type { WorkflowEntry } from '@noemata/frames/shared/workflows/workflow_entry.ts';
import {
  workflowCatalogs,
  workflowEntry as entry,
  workflowRunsTable,
  type WorkflowRunsRow,
} from '@noemata/frames/shared/blocks/nodes/blocks/workflows/workflows_fixtures.ts';
import { frameRuntimeResolver } from '@noemata/frames/shared/blocks/nodes/testing/frame_runtime_resolver.ts';
import type { Table } from '@noemata/table/table.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { documentFromDefinition } from '@noemata/frames/shared/testing/document_from_definition.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@block/workflows',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

/** The block renders as if on the `@noemata` hub page; entries under it are in `frame` scope. */
const HOST_PATH = '@frames/@noemata/index.page.json';
const HOST_FRAME_ID = '@noemata';

// Relative "last run" cells read against the wall clock, so the fixture anchors there.
const NOW = Date.now();
const MINUTE = 60_000;

function detection(
  title: string,
  every: string,
  execute: WorkflowDefinition['execute'],
): WorkflowDefinition {
  return { title, enabled: true, schedule: { every }, execute };
}

const threshold: WorkflowDefinition['execute'] = {
  threshold: {
    from: { from: 'spans', select: [{ as: { ErrorRate: 'countIf(IsError) / count()' } }] },
    value: 'ErrorRate',
    alert: { levels: { critical: { above: 0.05 } } },
  },
};

const disappears: WorkflowDefinition['execute'] = {
  disappears: {
    from: 'logs',
    group_by: 'ServiceName',
    alert: { levels: { critical: 'misses >= 3' } },
  },
};

const ENTRIES: WorkflowEntry[] = [
  entry(
    '@frames/@noemata/detectors.workflows.json',
    'server_api_errors',
    HOST_FRAME_ID,
    detection('Noemata server API errors over 5%', '5m', threshold),
  ),
  entry(
    '@frames/@noemata/detectors.workflows.json',
    'ingestion_stopped_traces',
    HOST_FRAME_ID,
    detection('Trace ingestion stopped', '5m', disappears),
  ),
  entry('@frames/@noemata/detectors.workflows.json', 'nightly_report', HOST_FRAME_ID, {
    title: 'Nightly usage report',
    enabled: false,
    schedule: { every: { day: { at: '07:00' } }, timezone: 'UTC' },
    execute: { steps: [{ '@expr/query': 'SELECT count() AS Requests FROM spans' }] },
  }),
  entry(
    '@frames/@noemata/client/detectors.workflows.json',
    'frame_render_latency',
    '@noemata/client',
    detection('Frame render p95 over 5s', '10m', threshold),
  ),
  entry(
    '@frames/@opentelemetry/detectors.workflows.json',
    'error_rate',
    '@opentelemetry',
    detection('Service error rate over 5%', '1m', threshold),
  ),
];

interface RunHistory {
  ref: string;
  runs: number;
  failures: number;
  lastAgoMinutes: number;
  outcome: 'completed' | 'failed' | 'aborted';
  error?: string;
  durationMs: number;
}

function runsTable(history: RunHistory[]): Table {
  return workflowRunsTable(
    history.map((run): WorkflowRunsRow => ({
      WorkflowRef: run.ref,
      RunCount: run.runs,
      FailureCount: run.failures,
      LastRunAt: new Date(NOW - run.lastAgoMinutes * MINUTE),
      LastOutcome: run.outcome,
      LastError: run.error ?? null,
      LastRunDurationMs: run.durationMs,
      LastPhaseMs: 90_000,
      RunDurationP95: Math.round(run.durationMs * 1.6),
    })),
  );
}

const HEALTHY: RunHistory[] = [
  {
    ref: ENTRIES[0]!.ref,
    runs: 12,
    failures: 0,
    lastAgoMinutes: 3,
    outcome: 'completed',
    durationMs: 850,
  },
  {
    ref: ENTRIES[1]!.ref,
    runs: 12,
    failures: 0,
    lastAgoMinutes: 2,
    outcome: 'completed',
    durationMs: 410,
  },
  {
    ref: ENTRIES[3]!.ref,
    runs: 6,
    failures: 0,
    lastAgoMinutes: 7,
    outcome: 'completed',
    durationMs: 1_300,
  },
  {
    ref: ENTRIES[4]!.ref,
    runs: 60,
    failures: 0,
    lastAgoMinutes: 1,
    outcome: 'completed',
    durationMs: 2_100,
  },
];

const FAILING: RunHistory[] = [
  HEALTHY[0]!,
  {
    ref: ENTRIES[1]!.ref,
    runs: 12,
    failures: 4,
    lastAgoMinutes: 2,
    outcome: 'failed',
    error: 'Code: 60. DB::Exception: Unknown table expression identifier `logs`',
    durationMs: 120,
  },
  { ...HEALTHY[2]!, outcome: 'aborted', lastAgoMinutes: 40 },
  HEALTHY[3]!,
];

interface WorkflowsStoryProps {
  input: BlockWorkflowsInput;
  entries?: WorkflowEntry[];
  /** The `workflow_runs` rows the deferred query answers with; a promise that never settles keeps the run columns pending. */
  runs?: Table | 'pending';
}

function WorkflowsStory({
  input,
  entries = ENTRIES,
  runs = runsTable(HEALTHY),
}: WorkflowsStoryProps) {
  const runtime = useMemo(
    () =>
      createMockFrameRuntime({
        document: documentFromDefinition(
          pageDocumentKind,
          { title: 'Noemata', page: { '@block/text': { text: '' } } },
          { path: HOST_PATH },
        ),
        engine: {
          query: () => (runs === 'pending' ? new Promise<Table>(() => {}) : Promise.resolve(runs)),
        },
      }),
    [runs],
  );
  const resolver = useMemo<FrameResolver>(
    () => ({
      ...frameRuntimeResolver(runtime),
      catalogs: workflowCatalogs(entries),
    }),
    [runtime, entries],
  );
  return (
    <ElementStory
      block={{ '@block/workflows': input }}
      frameRuntime={runtime}
      frameResolver={resolver}
    />
  );
}

/** The default: the workflows defined beside the host frame, with their run history. */
export const Basic = meta.story({
  name: 'Basic',
  render: () => <WorkflowsStory input={{ title: 'Workflows' }} />,
});

/** `subtree` adds the frames beneath the host; `all` lists the workspace and adds the Frame column. */
export const Subtree = meta.story({
  name: 'Subtree scope',
  render: () => <WorkflowsStory input={{ title: 'Workflows', scope: 'subtree' }} />,
});

export const All = meta.story({
  name: 'All workflows',
  render: () => (
    <WorkflowsStory input={{ title: 'Workflows', scope: 'all', content_height: 'auto' }} />
  ),
});

/** A failed and an aborted run: the outcome column carries the verdict, the drawer the error. */
export const Failures = meta.story({
  name: 'With failures',
  render: () => (
    <WorkflowsStory
      input={{
        title: 'Workflows',
        scope: 'all',
        content_height: 'auto',
        as: { selected: 'row' },
        row_trigger: {
          click: {
            '@block/drawer': {
              title: { '@expr/get_context': 'Title' },
              '@block/kv': {
                from: 'row',
                columns: [
                  { title: 'Ref', value: 'Ref' },
                  { title: 'Schedule', value: 'Schedule' },
                  { title: 'Last outcome', value: 'LastOutcome' },
                  { title: 'Last error', value: 'LastError' },
                  { title: 'Failures', value: 'FailureCount', format: 'number' },
                ],
              },
            },
          },
        },
      }}
      runs={runsTable(FAILING)}
    />
  ),
});

/** `columns` replaces the default set and may name any row or run field. */
export const CustomColumns = meta.story({
  name: 'Custom columns',
  render: () => (
    <WorkflowsStory
      input={{
        title: 'Detectors',
        compact: true,
        columns: [
          { title: 'Name', value: 'Name' },
          { title: 'Kind', value: 'Kind' },
          { title: 'Stateful', value: 'Stateful' },
          {
            title: 'p95',
            value: 'RunDurationP95',
            format: { duration: { input: 'milliseconds' } },
          },
          { title: 'Failure rate', value: 'FailureCount' },
        ],
      }}
    />
  ),
});

/** The run columns shimmer until the deferred query lands; the definitions render at once. */
export const PendingRuns = meta.story({
  name: 'Run history pending',
  render: () => <WorkflowsStory input={{ title: 'Workflows' }} runs="pending" />,
});

/** No workflow in scope: the table's empty state. */
export const Empty = meta.story({
  name: 'Empty',
  render: () => (
    <WorkflowsStory
      input={{
        title: 'Workflows',
        empty: 'No workflows are configured beside this frame.',
      }}
      entries={[]}
    />
  ),
});
