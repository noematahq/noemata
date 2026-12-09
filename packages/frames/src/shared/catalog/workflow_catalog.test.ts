import { describe, expect, test, onTestFinished } from 'vitest';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { workflowEntry } from '../blocks/nodes/blocks/workflows/workflows_fixtures.ts';
import { workspaceCatalogs } from '../testing/workspace_catalogs.ts';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import { ALL_CATALOG_FILES } from './catalog_filter.ts';
import { scheduleSummary, WORKFLOW_CATALOG, workflowKind } from './workflow_catalog.ts';

const threshold: WorkflowDefinition = {
  enabled: true,
  title: 'API errors',
  schedule: { every: '5m' },
  execute: {
    threshold: {
      emit: { log: {} },
      from: { from: 'spans', select: [{ as: { Errors: 'countIf(IsError)' } }] },
      value: 'Errors',
      alert: { levels: { critical: { above: 5 } } },
    },
  },
};

const pipeline: WorkflowDefinition = {
  title: 'Nightly report',
  enabled: false,
  schedule: { every: { day: { at: '07:00' } }, timezone: 'UTC' },
  execute: { steps: [{ '@expr/literal': 1 }] },
};

test.each(['use', 'markdown'])('a %s guide serializes only its reachable helpers', async (kind) => {
  const file = '@frames/checks.workflows.json';
  const library = '@frames/shared.templates.json';
  const guide = kind === 'use' ? { use: '#body' } : '```block\n{"@block/use_lazy":"#body"}\n```';
  const store = await createMemoryFrameStore({
    [file]: {
      workflows: {
        check: {
          ...pipeline,
          guide,
          execute: { steps: [{ '@expr/use': './execution.templates.json#run' }] },
        },
        plain: { ...pipeline, guide: 'No cells.' },
      },
      templates: {
        blocks: {
          body: {
            reference: {
              '@block/md':
                '```block\n{"@block/text":{"text":{"@expr/use":"./shared.templates.json#label"}}}\n```',
            },
          },
          unused: { reference: { '@block/text': 'unused' } },
        },
      },
    },
    [library]: {
      templates: {
        expressions: {
          label: { reference: { '@expr/use': '#value' } },
          value: { reference: { '@expr/literal': 'Guide label' } },
          unused: { reference: { '@expr/literal': 'unused' } },
        },
      },
    },
    '@frames/execution.templates.json': {
      templates: { expressions: { run: { reference: { '@expr/literal': 'execution only' } } } },
    },
  });
  const lifetime = new AbortController();
  onTestFinished(() => {
    lifetime.abort();
    store.dispose();
  });
  const rows = await WORKFLOW_CATALOG.list(store, ALL_CATALOG_FILES, lifetime.signal, {
    plan: false,
  });
  expect(
    rows.map(({ Name, GuideBlock }) => ({ Name, GuideBlock: GuideBlock?.value ?? null })),
  ).toEqual([
    {
      Name: 'check',
      GuideBlock: {
        '@block/context': {
          extend: {
            _templateRegistry: {
              '@expr/literal': {
                file_id: file,
                files: {
                  [file]: { blocks: { body: { reference: { '@block/md': expect.any(String) } } } },
                  [library]: {
                    expressions: {
                      label: { reference: { '@expr/use': `${library}#value` } },
                      value: { reference: { '@expr/literal': 'Guide label' } },
                    },
                  },
                },
              },
            },
          },
          block:
            kind === 'use'
              ? { '@block/use_lazy': `${file}#body` }
              : { '@block/md': { text: expect.any(String), size: 'sm' } },
        },
      },
    },
    {
      Name: 'plain',
      GuideBlock: {
        '@block/context': {
          extend: { _templateRegistry: { '@expr/literal': { file_id: file, files: {} } } },
          block: { '@block/md': { text: 'No cells.', size: 'sm' } },
        },
      },
    },
  ]);
});

describe('workflow catalog rows', () => {
  test('summarizes the schedule as one phrase', () => {
    expect(scheduleSummary(threshold)).toBe('every 5m');
    expect(scheduleSummary(pipeline)).toBe('daily at 07:00');
    expect(
      scheduleSummary({
        ...pipeline,
        schedule: { every: { week: { on: 'monday' } }, timezone: 'UTC' },
      }),
    ).toBe('weekly on monday');
    expect(
      scheduleSummary({
        ...pipeline,
        schedule: { every: { month: { on: 1, at: '09:00' } }, timezone: 'UTC' },
      }),
    ).toBe('monthly on day 1 at 09:00');
    expect(scheduleSummary({ ...pipeline, schedule: false })).toBe('off');
  });

  test('names what a workflow executes', () => {
    const kind = (definition: WorkflowDefinition) =>
      workflowKind(
        workflowEntry('@frames/detectors.workflows.json', 'kind', null, definition).resolved.source,
      );
    expect(kind(threshold)).toBe('threshold');
    expect(kind(pipeline)).toBe('pipeline');
    expect(
      kind({
        ...pipeline,
        execute: { detect: { appears: { from: 'spans', group_by: 'ServiceName' } } },
      }),
    ).toBe('appears');
  });

  test('lists the guide and the block that renders it, or null for a workflow without one', async () => {
    const path = '@frames/detectors.workflows.json';
    const use = { ref: '@frames/guides.templates.json#/block/latency' };
    const entries = [
      workflowEntry(path, 'errors', null, { ...threshold, guide: '# Reading API errors' }),
      workflowEntry(path, 'latency', null, { ...threshold, guide: { use } }),
      workflowEntry(path, 'tables', null, {
        ...threshold,
        guide: { text: '[Table](frame:tables/{Table})', extend: { Table: 'events' } },
      }),
      workflowEntry(path, 'nightly', null, pipeline),
    ];
    const rows = await WORKFLOW_CATALOG.list(
      workspaceCatalogs({ listWorkflows: async () => ({ entries, errors: new Map() }) }),
      ALL_CATALOG_FILES,
      AbortSignal.timeout(10_000),
      { plan: false },
    );
    expect(
      rows.map(({ Name, GuideBlock }) => ({ Name, GuideBlock: GuideBlock?.value ?? null })),
    ).toEqual([
      {
        Name: 'errors',
        GuideBlock: {
          '@block/context': {
            extend: { _templateRegistry: { '@expr/literal': { file_id: path, files: {} } } },
            block: { '@block/md': { text: '# Reading API errors', size: 'sm' } },
          },
        },
      },
      {
        Name: 'latency',
        GuideBlock: {
          '@block/context': {
            extend: { _templateRegistry: { '@expr/literal': { file_id: path, files: {} } } },
            block: { '@block/use_lazy': use },
          },
        },
      },
      { Name: 'nightly', GuideBlock: null },
      {
        Name: 'tables',
        GuideBlock: {
          '@block/context': {
            extend: { _templateRegistry: { '@expr/literal': { file_id: path, files: {} } } },
            block: {
              '@block/md': {
                text: '[Table](frame:tables/{Table})',
                size: 'sm',
                extend: { Table: 'events' },
              },
            },
          },
        },
      },
    ]);
  });

  test('adds a row for a file the plan could not compare, with every Change null', async () => {
    const path = '@frames/detectors.workflows.json';
    const entries = [workflowEntry(path, 'errors', null, threshold)];
    const unreadable = new Error('served revision: Unexpected token');
    const rows = await WORKFLOW_CATALOG.list(
      workspaceCatalogs({
        listWorkflows: async () => ({ entries, errors: new Map() }),
        planChanges: async () => ({
          changes: new Map(),
          errors: [{ path: '@frames/old.workflows.json', error: unreadable }],
        }),
      }),
      ALL_CATALOG_FILES,
      AbortSignal.timeout(10_000),
      { plan: true },
    );
    expect(rows.map(({ Ref, Change, Error }) => ({ Ref, Change, Error }))).toEqual([
      { Ref: '@frames/detectors.workflows.json#errors', Change: null, Error: null },
      { Ref: '@frames/old.workflows.json', Change: null, Error: unreadable.message },
    ]);
  });
});

test('a listing encodes the definition of each workflow as its JSON text', async () => {
  const store = await createMemoryFrameStore({
    '@frames/checks.workflows.json': { workflows: { threshold, pipeline } },
  });
  const lifetime = new AbortController();
  onTestFinished(() => {
    lifetime.abort();
    store.dispose();
  });
  const rows = await WORKFLOW_CATALOG.list(store, ALL_CATALOG_FILES, lifetime.signal, {
    plan: false,
  });
  expect(
    rows.map((row) => ({
      name: row.Name,
      text: row.Definition?.text === JSON.stringify(row.Definition?.value),
    })),
  ).toEqual([
    { name: 'pipeline', text: true },
    { name: 'threshold', text: true },
  ]);
});
