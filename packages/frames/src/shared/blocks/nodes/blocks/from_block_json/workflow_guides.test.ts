import { of } from 'rxjs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { WorkflowGuide } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { ALL_CATALOG_FILES } from '../../../../catalog/catalog_filter.ts';
import { WORKFLOW_CATALOG } from '../../../../catalog/workflow_catalog.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { createMockDBEngine } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { findSnapshotNode } from '../../testing/find_snapshot_node.ts';
import { innermostErrorMessage } from '../../testing/innermost_error_message.ts';
import { PageRenderHost } from '../../../../store/page_render_host.ts';
import { createFrameFixture, type FrameFixture } from '../../../../testing/frame_fixture.ts';
import { TEMPLATE_REGISTRY_KEY } from '../../../../templates/template_registry.ts';
import { WorkflowRunContext } from '../../../../workflows/runtime/run_context.ts';
import { workflowRunFixture } from '../../../../workflows/runtime/testing/workflow_run_fixture.ts';
import { createMockCommandRunner } from '../../../../commands/testing/mock_command_runner.ts';

const cell = (source: unknown): string => ['```block', JSON.stringify(source), '```'].join('\n');

const VIEW: FrameDefinition = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const WORKFLOW = {
  title: 'Errors',
  enabled: true,
  schedule: { every: '5m' },
  execute: { threshold: { from: 'logs', value: 'count()' } },
};

const ERRORS_REF = '@frames/svc/index.workflows.json#errors';

/** A table whose column uses a template from `shared.templates.json`. */
const TABLE = {
  '@block/table': {
    from: { '@expr/data_table': [{ name: 'a' }, { name: 'b' }] },
    columns: [{ title: '', '@block/use': './shared.templates.json#/block/inner' }],
  },
};

/**
 * Files for a workflow `errors` on `svc` with `guide`, and the templates a
 * guide can reference: `local` in the workflows file and `label` in a file beside it.
 */
function files(guide: WorkflowGuide | undefined) {
  return {
    '@frames/index.frame.json': VIEW,
    '@frames/detections/index.frame.json': VIEW,
    '@frames/svc/index.frame.json': VIEW,
    '@frames/svc/index.workflows.json': {
      workflows: { errors: { ...WORKFLOW, ...(guide !== undefined && { guide }) } },
      templates: {
        blocks: {
          local: { reference: { '@block/md': 'workflow local' } },
          greeting: { reference: { '@block/md': { '@expr/handlebars': 'Hello {{name}}' } } },
        },
      },
    },
    // The template uses another file with `@block/use`, which loads with the file.
    '@frames/svc/cards.templates.json': {
      templates: {
        blocks: {
          label: { reference: { '@block/use': './shared.templates.json#/block/inner' } },
          // A frame scope must fall back to the template registry loaded with this file.
          context_table: { reference: { '@block/context': { route: 'detections', ...TABLE } } },
          frame_table: { reference: { '@block/frame': { route: 'detections', ...TABLE } } },
        },
      },
    },
    '@frames/svc/shared.templates.json': {
      templates: { blocks: { inner: { reference: { '@block/md': 'external' } } } },
    },
  };
}

/**
 * Returns rendered Markdown cell text, an empty state's message, or the
 * innermost error message for a failed node.
 */
function guideTexts(node: SnapshotNode | null): string[] {
  if (node === null) {
    return [];
  }
  if (node.error !== undefined) {
    return [`error: ${innermostErrorMessage(node.error)}`];
  }
  if (node.type === '@element/empty') {
    return [`empty: ${String(node.props?.message)}`];
  }
  if (node.type === '@element/table') {
    const { rows } = node.props?.children as { rows: Array<Record<string, SnapshotNode>> };
    return rows.flatMap((row) => Object.values(row).flatMap(guideTexts));
  }
  if (node.type === '@element/md' && typeof node.props?.text === 'string') {
    const children = node.props.children as SnapshotNode[] | undefined;
    return children === undefined ? [node.props.text] : children.flatMap(guideTexts);
  }
  const children = node.props?.children;
  if (Array.isArray(children)) {
    return children.flatMap((child) => guideTexts(child as SnapshotNode));
  }
  if (children !== null && typeof children === 'object') {
    // A panel's children are slots; only its body holds the guide.
    const slots = children as Record<string, unknown>;
    if ('body' in slots) {
      return guideTexts(slots.body as SnapshotNode);
    }
    return guideTexts(children as SnapshotNode);
  }
  return [];
}

/** The render hosts of the test in progress, which are disposed after it. */
let hosts = new DisposableStack();
afterEach(() => {
  hosts.dispose();
  hosts = new DisposableStack();
});

/**
 * Renders the workflow guide selected by `ref` on the `detections` route, as
 * the core `guide` template does. When `inRun` is true, the render includes a
 * workflow run context.
 */
async function renderGuide(
  fixture: FrameFixture,
  ref: string,
  { inRun = false }: { inRun?: boolean } = {},
) {
  const store = fixture.store();
  const host = hosts.use(
    new PageRenderHost(store, createMockDBEngine(), createMockCommandRunner()),
  );
  const [{ runtime }, templateRegistry] = await Promise.all([
    host.resolve('detections'),
    store.getTemplateRegistry('detections'),
  ]);
  const engine = await createTestEngine(undefined, undefined, () => {}, runtime, host);
  if (inRun) {
    engine.getRootContext().set(WorkflowRunContext, of(workflowRunFixture()));
  }
  engine.render({
    '@block/context': {
      extend: {
        [TEMPLATE_REGISTRY_KEY]: { '@expr/literal': templateRegistry },
        workflow_ref: { '@expr/literal': ref },
        guide_workflow: { '@expr/from_workflows': { where: 'Ref = {workflow_ref:String}' } },
      },
      block: {
        '@block/from_block_json': {
          value: { '@expr/get': 'guide_workflow.GuideBlock' },
          empty: 'No guide for this workflow.',
        },
      },
    },
  } as AbstractBlock);
  await engine.waitUntilSettled();
  return { engine, texts: () => guideTexts(engine.buildSnapshot().root) };
}

describe('workflow guides rendered by @block/from_block_json', () => {
  test('renders the block cells of a Markdown guide', async () => {
    const fixture = await createFrameFixture(
      files(
        [
          cell({ '@block/use_lazy': './cards.templates.json#/block/label' }),
          cell({ '@block/use_lazy': '#/block/local' }),
        ].join('\n\n'),
      ),
    );
    const { engine, texts } = await renderGuide(fixture, ERRORS_REF);
    try {
      expect(texts()).toEqual(['external', 'workflow local']);

      await fixture.write('@frames/svc/shared.templates.json', {
        templates: { blocks: { inner: { reference: { '@block/md': 'edited' } } } },
      });
      await vi.waitFor(() => expect(texts()).toEqual(['edited', 'workflow local']));
    } finally {
      engine.dispose();
    }
  });

  test('a regular use in a guide cell uses the libraries loaded with the workflow', async () => {
    const fixture = await createFrameFixture(
      files(cell({ '@block/use': './cards.templates.json#/block/label' })),
    );
    const { engine, texts } = await renderGuide(fixture, ERRORS_REF);
    try {
      expect(texts()).toEqual(['external']);
    } finally {
      engine.dispose();
    }
  });

  test.each([
    ['a relative ref', { ref: './cards.templates.json#/block/label' }, ['external']],
    ['a private template ref', '#/block/local', ['workflow local']],
    [
      'a table in @block/context with frame',
      { ref: './cards.templates.json#/block/context_table' },
      ['external', 'external'],
    ],
    [
      'a table in @block/frame',
      { ref: './cards.templates.json#/block/frame_table' },
      ['external', 'external'],
    ],
    ['params', { ref: '#/block/greeting', params: { name: 'on-call' } }, ['Hello on-call']],
  ])('renders a { use } guide with %s', async (_name, use, expected) => {
    const fixture = await createFrameFixture(files({ use }));
    const { engine, texts } = await renderGuide(fixture, ERRORS_REF);
    try {
      expect(texts()).toEqual(expected);
    } finally {
      engine.dispose();
    }
  });

  test('renders a Markdown guide at size sm with cells on', async () => {
    const fixture = await createFrameFixture(files('Read the error logs.'));
    const { engine } = await renderGuide(fixture, ERRORS_REF);
    try {
      const md = findSnapshotNode(engine.buildSnapshot().root, '@element/md');
      expect(md?.props).toMatchObject({ text: 'Read the error logs.', size: 'sm', cells: true });
    } finally {
      engine.dispose();
    }
  });

  test('a Markdown guide uses extend bindings in prose links and cells', async () => {
    const fixture = await createFrameFixture(
      files({
        text: [
          'Open [the service](frame:svc/{name}).',
          cell({ '@block/use_lazy': '#/block/greeting' }),
        ].join('\n\n'),
        extend: { name: 'api' },
      }),
    );
    const { engine, texts } = await renderGuide(fixture, ERRORS_REF);
    try {
      const md = findSnapshotNode(engine.buildSnapshot().root, '@element/md');
      expect(String(md?.props?.text).split('\n\n')[0]).toBe('Open [the service](frame:svc/api).');
      expect(texts()).toEqual(['Hello api']);
    } finally {
      engine.dispose();
    }
  });

  test.each([
    ['the workflow has no guide', undefined, ERRORS_REF],
    ['no workflow matches', 'Guide', '@frames/svc/index.workflows.json#missing'],
  ])('shows the empty message when %s', async (_name, guide, ref) => {
    const fixture = await createFrameFixture(files(guide));
    const { engine, texts } = await renderGuide(fixture, ref);
    try {
      expect(texts()).toEqual(['empty: No guide for this workflow.']);
    } finally {
      engine.dispose();
    }
  });

  test('a { use } guide fails in a workflow run', async () => {
    const fixture = await createFrameFixture(files({ use: '#/block/local' }));
    const { engine, texts } = await renderGuide(fixture, ERRORS_REF, { inRun: true });
    try {
      expect(texts()).toEqual([
        'error: Template "@frames/svc/index.workflows.json#/block/local" uses a lazy template, which a workflow run cannot load. Use @block/use or @expr/use.',
      ]);
    } finally {
      engine.dispose();
    }
  });
});

test('renders private workflow helpers after the guide crosses a JSON boundary', async ({
  onTestFinished,
}) => {
  const lifetime = new AbortController();
  onTestFinished(() => lifetime.abort());
  const documents = files({ use: '#/block/local' });
  const fixture = await createFrameFixture({
    ...documents,
    '@frames/svc/index.workflows.json': {
      ...documents['@frames/svc/index.workflows.json'],
      templates: {
        blocks: {
          local: {
            reference: {
              '@block/use': './cards.templates.json#/block/label',
            },
          },
        },
      },
    },
  });
  const store = fixture.store();
  onTestFinished(() => store.dispose());
  const rows = await WORKFLOW_CATALOG.list(store, ALL_CATALOG_FILES, lifetime.signal, {
    plan: false,
  });
  const value = JSON.stringify(rows.find(({ Ref }) => Ref === ERRORS_REF)!.GuideBlock);
  const engine = await createTestEngine();
  onTestFinished(() => engine.dispose());
  const snapshot = await renderAndSettle(engine, { '@block/from_block_json': { value } });
  expect({ errors: snapshot.errorCount, texts: guideTexts(snapshot.root) }).toEqual({
    errors: 0,
    texts: ['external'],
  });
});
