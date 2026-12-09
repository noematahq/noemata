import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { walkQueryExpressions } from '@noemata/frames/shared/blocks/nodes/expressions/query/resolve_query_expressions.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { templatesDocumentKind } from '@noemata/frames/shared/templates/templates_document_kind.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { resolveViewNode } from '@noemata/frames/shared/view/resolve/resolve_view_node.ts';
import { ViewNode } from '@noemata/frames/shared/view/model/view_node.ts';
import { workflowsDocumentKind } from '@noemata/frames/shared/workflows/workflows_document_kind.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { pageDocumentKind } from '@noemata/frames/shared/document/page_document_kind.ts';
import { defaultTestConfiguration } from './configuration.ts';
import { runFramePhase, runGuidePhase, runWorkflowPhase } from './run_tests.ts';

vi.mock(
  import('@noemata/frames/shared/view/resolve/resolve_view_node.ts'),
  async (importOriginal) => {
    const original = await importOriginal();
    return { ...original, resolveViewNode: vi.fn(original.resolveViewNode) };
  },
);
vi.mock(
  import('@noemata/frames/shared/blocks/nodes/expressions/query/resolve_query_expressions.ts'),
  async (importOriginal) => {
    const original = await importOriginal();
    return { ...original, walkQueryExpressions: vi.fn(original.walkQueryExpressions) };
  },
);

const CORE_WORKFLOW_TEMPLATES = readFileSync(
  new URL('../../../../packages/integrations/core/@core/workflows.templates.json', import.meta.url),
  'utf8',
);

const LOGS_VIEW = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const COUNT_LOGS = { '@expr/query': { from: 'logs', select: ['count() AS n'] } };

const STAT_PAGE = {
  '@block/context': {
    extend: { rows: COUNT_LOGS },
    block: { '@block/use': './blocks.templates.json#/block/stat' },
  },
};

const GUIDE_CELL = ['```block', JSON.stringify({ '@block/text': { text: 'cell' } }), '```'].join(
  '\n',
);

/** Returns the number of occurrences of each key. */
function countBy(keys: readonly string[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Object.fromEntries(counts);
}

test('parses each document and compiles each view once across the test phases', async () => {
  const fixture = await createFrameFixture({
    '@frames/@core/workflows.templates.json': CORE_WORKFLOW_TEMPLATES,
    '@frames/views/logs.frame.json': LOGS_VIEW,
    '@frames/svc/index.frame.json': {
      view: { imports: { 'views/logs': { tables: ['logs'] } }, tables: {} },
    },
    '@frames/svc/index.page.json': { title: 'Service', page: STAT_PAGE },
    '@frames/svc/errors.page.json': { title: 'Errors', page: STAT_PAGE },
    '@frames/svc/blocks.templates.json': {
      templates: {
        blocks: {
          stat: { reference: { '@block/stat': { title: 'n', value: { '@expr/get': 'rows' } } } },
        },
      },
    },
    '@frames/svc/index.workflows.json': {
      workflows: {
        count: {
          title: 'Count',
          enabled: true,
          schedule: false,
          execute: { steps: [COUNT_LOGS] },
          guide: `Prose.\n\n${GUIDE_CELL}`,
        },
      },
    },
    '@frames/+/detections/workflows/{WorkflowName}/index.frame.json': {
      ...LOGS_VIEW,
      scope: { params: ['WorkflowName'] },
    },
    '@frames/+/detections/workflows/{WorkflowName}/instances/{InstanceKey}/index.frame.json': {
      ...LOGS_VIEW,
      scope: { params: ['InstanceKey'] },
    },
  });
  // Every parse of a file of a kind goes through the `parse` of its kind record.
  const parses = {
    frame: vi.spyOn(frameDocumentKind, 'parse'),
    page: vi.spyOn(pageDocumentKind, 'parse'),
    templates: vi.spyOn(templatesDocumentKind, 'parse'),
    workflows: vi.spyOn(workflowsDocumentKind, 'parse'),
  };
  const parameterize = vi.spyOn(ViewNode.prototype, 'parameterize');
  const store = fixture.store();
  const dbEngine = createMockDBEngine();
  const signal = new AbortController().signal;
  const tests = defaultTestConfiguration();

  const validation = await store.validateAll();
  const frame = await runFramePhase(dbEngine, signal, {
    ...tests,
    store,
    // Two states of each page render each route twice over the same documents.
    cases: [
      { route: 'svc' },
      { route: 'svc', url: { tab: 'other' } },
      { route: 'svc/errors' },
      { route: 'svc/errors', url: { tab: 'other' } },
    ],
  });
  const workflows = await runWorkflowPhase(dbEngine, signal, {
    ...tests,
    store,
    logger: SILENT_LOGGER,
    checkCredential: async () => {},
  });
  const guides = await runGuidePhase(dbEngine, signal, { ...tests, store });

  expect({
    validated: validation.ok,
    frames: frame.ok && frame.report.outcomes.map((o) => `${o.target} (${o.label}): ${o.settled}`),
    workflows: workflows.outcomes.map((o) => `${o.ref}: ${o.ok}`),
    guides: guides.outcomes.map((o) => `${o.target} (${o.label}): ${o.skipped ?? o.settled}`),
    rereadPaths: [...fixture.reads].filter(([, count]) => count > 1).map(([path]) => path),
    parses: countBy(
      Object.entries(parses).flatMap(([kind, spy]) =>
        spy.mock.calls.map(([, path]) => `${kind} ${path}`),
      ),
    ),
    viewNodes: countBy(vi.mocked(resolveViewNode).mock.calls.map(([document]) => document.path)),
    routeViews: new Set(parameterize.mock.results.map((result) => result.value)).size,
    queryWalks: countBy(
      vi.mocked(walkQueryExpressions).mock.calls.map(([query]) => JSON.stringify(query)),
    ),
  }).toEqual({
    validated: true,
    frames: [
      'svc (case 1): true',
      'svc (case 2): true',
      'svc/errors (case 1): true',
      'svc/errors (case 2): true',
    ],
    workflows: ['@frames/svc/index.workflows.json#count: true'],
    guides: [
      '@frames/svc/index.workflows.json#count (guide on workflow page): true',
      '@frames/svc/index.workflows.json#count (guide on instance page): the workflow has no detection record in the window this route renders at',
    ],
    rereadPaths: [],
    parses: {
      'frame @frames/+/detections/workflows/{WorkflowName}/index.frame.json': 1,
      'frame @frames/+/detections/workflows/{WorkflowName}/instances/{InstanceKey}/index.frame.json': 1,
      'frame @frames/svc/index.frame.json': 1,
      'frame @frames/views/logs.frame.json': 1,
      'page @frames/svc/errors.page.json': 1,
      'page @frames/svc/index.page.json': 1,
      'templates @frames/@core/workflows.templates.json': 1,
      'templates @frames/svc/blocks.templates.json': 1,
      'workflows @frames/svc/index.workflows.json': 1,
    },
    viewNodes: {
      '@frames/+/detections/workflows/{WorkflowName}/index.frame.json': 1,
      '@frames/+/detections/workflows/{WorkflowName}/instances/{InstanceKey}/index.frame.json': 1,
      '@frames/svc/index.frame.json': 1,
      '@frames/views/logs.frame.json': 1,
    },
    // `svc` and `svc/errors` render the view of `svc` under equal scopes and share one
    // parameterized view; the guide phase also renders the workflow page.
    routeViews: 2,
    // The two page queries, workflow step, and core template query each have one walk.
    queryWalks: {
      '{"@expr/query":{"from":"logs","select":["count() AS n"]}}': 3,
      '{"@expr/unbound_query":{"from":"_catalog","select":["*"],"where":"Ref = {workflow_ref:String}"}}': 1,
    },
  });
});
