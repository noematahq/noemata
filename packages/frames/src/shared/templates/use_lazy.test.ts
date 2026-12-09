import { afterEach, describe, expect, test, vi } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { AuthoredWorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine } from '../blocks/nodes/testing/create_test_engine.ts';
import type { SnapshotNode } from '../blocks/runtime/snapshot.ts';
import { PageRenderHost } from '../store/page_render_host.ts';
import {
  createFrameFixture,
  type FrameFixture,
  type FrameFixtureFile,
} from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import { createMockCommandRunner } from '../commands/testing/mock_command_runner.ts';
import { TEMPLATE_REGISTRY_KEY } from './template_registry.ts';

const VIEW: FrameDefinition = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const CARDS = {
  templates: {
    blocks: { label: { reference: { '@block/text': 'from a block template' } } },
    expressions: { greeting: { reference: { '@expr/literal': 'from an expression template' } } },
  },
};

/** The innermost error message of `node`, or `null` when it rendered. */
function innermostError(node: SnapshotNode | null): string | null {
  let error: unknown = node?.error;
  while (error instanceof Error && error.cause instanceof Error) {
    error = error.cause;
  }
  return error instanceof Error ? error.message : null;
}

/** The render hosts of the test in progress, which are disposed after it. */
let hosts = new DisposableStack();
afterEach(() => {
  hosts.dispose();
  hosts = new DisposableStack();
});

/** Renders `block` on the `svc` frame with its template registry, reading files from `fixture`. */
async function mount(fixture: FrameFixture, block: object) {
  const store = fixture.store();
  const host = hosts.use(
    new PageRenderHost(store, createMockDBEngine(), createMockCommandRunner()),
  );
  const [{ runtime }, templateRegistry] = await Promise.all([
    host.resolve('svc'),
    store.getTemplateRegistry('svc'),
  ]);
  const engine = await createTestEngine(undefined, undefined, () => {}, runtime, host);
  engine.render({
    '@block/context': {
      extend: { [TEMPLATE_REGISTRY_KEY]: { '@expr/literal': templateRegistry } },
      block,
    },
  } as AbstractBlock);
  await engine.waitUntilSettled();
  return engine;
}

/** The root snapshot of `block` rendered on the `svc` frame with `files`. */
async function render(files: Record<string, FrameFixtureFile>, block: object) {
  const engine = await mount(await createFrameFixture(files), block);
  const root = engine.buildSnapshot().root;
  engine.dispose();
  return root;
}

describe('@block/use_lazy and @expr/use_lazy', () => {
  test('load templates from a file the page does not reference', async () => {
    const root = await render(
      { '@frames/svc/index.frame.json': VIEW, '@frames/svc/cards.templates.json': CARDS },
      {
        '@block/stack': {
          items: [
            { '@block/use_lazy': '@frames/svc/cards.templates.json#label' },
            {
              '@block/text': {
                '@expr/use_lazy': '@frames/svc/cards.templates.json#/expr/greeting',
              },
            },
          ],
        },
      },
    );
    const items = root?.props?.children as SnapshotNode[];
    expect(items.map((item) => item.props?.text)).toEqual([
      'from a block template',
      'from an expression template',
    ]);
  });

  test('reload when an overlay of a loaded file changes', async () => {
    const fixture = await createFrameFixture({
      '@frames/svc/index.frame.json': VIEW,
      '@frames/svc/cards.templates.json': {
        templates: { blocks: { label: { reference: { '@block/text': 'first' } } } },
      },
    });
    const engine = await mount(fixture, {
      '@block/use_lazy': '@frames/svc/cards.templates.json#label',
    });
    const text = () => engine.buildSnapshot().root?.props?.text;
    try {
      expect(text()).toBe('first');
      await fixture.write('@frames/svc/cards.templates.overrides.json', {
        templates: { blocks: { label: { reference: { '@block/text': 'second' } } } },
      });
      await vi.waitFor(() => expect(text()).toBe('second'));
    } finally {
      engine.dispose();
    }
  });

  test('fail when the file does not exist', async () => {
    const root = await render(
      { '@frames/svc/index.frame.json': VIEW },
      { '@block/use_lazy': '@frames/svc/missing.templates.json#label' },
    );
    expect(innermostError(root)).toBe('No template file at "@frames/svc/missing.templates.json".');
  });

  test('fail when a shared page names a local file', async () => {
    const root = await render(
      { '@frames/svc/index.frame.json': VIEW, '@frames/svc/.local/cards.templates.json': CARDS },
      { '@block/use_lazy': '@frames/svc/.local/cards.templates.json#label' },
    );
    expect(innermostError(root)).toContain('@frames/svc/.local/cards.templates.json');
  });

  test('resolve the source of a block in a loaded file, including inside an embedded frame', async () => {
    const panel = (title: string) => ({ '@block/panel': { title, '@block/text': 'body' } });
    const fixture = await createFrameFixture({
      '@frames/svc/index.frame.json': VIEW,
      '@frames/other/index.frame.json': VIEW,
      '@frames/svc/cards.templates.json': {
        templates: {
          blocks: {
            card: {
              reference: {
                '@block/column': {
                  items: [
                    panel('Direct'),
                    { '@block/frame': { route: 'other', block: panel('Framed') } },
                  ],
                },
              },
            },
          },
        },
      },
    });
    const engine = await mount(fixture, {
      '@block/use_lazy': '@frames/svc/cards.templates.json#card',
    });
    try {
      const boundaries: SnapshotNode[] = [];
      const collect = (value: unknown): void => {
        if (Array.isArray(value)) {
          value.forEach(collect);
        } else if (value !== null && typeof value === 'object') {
          const node = value as SnapshotNode;
          if (node.type === '@element/inspectable') {
            boundaries.push(node);
          }
          Object.values(node.props ?? {}).forEach(collect);
        }
      };
      collect(engine.buildSnapshot().root);
      expect(
        boundaries.map((node) => {
          return [engine.getNodeSourceLocation(node.id)?.path, engine.getNodePointer(node.id)];
        }),
      ).toEqual([
        [
          '@frames/svc/cards.templates.json',
          '/templates/blocks/card/reference/@block~1column/items/0',
        ],
        [
          '@frames/svc/cards.templates.json',
          '/templates/blocks/card/reference/@block~1column/items/1/@block~1frame/block',
        ],
      ]);
    } finally {
      engine.dispose();
    }
  });
});

describe('validation of lazy template uses', () => {
  /** Groups `validateAll` error diagnostics by the frame or file id. */
  async function issues(files: Record<string, FrameFixtureFile>) {
    const store = (await createFrameFixture(files)).store();
    const { diagnostics } = await store.validateAll();
    return serializeDiagnosticsById(diagnostics.errors);
  }

  test('reports a lazy ref to a missing template file', async () => {
    expect(
      await issues({
        '@frames/svc/index.frame.json': VIEW,
        '@frames/svc/index.page.json': {
          title: 'Service',
          page: { '@block/fragment': null },
          templates: {
            blocks: {
              card: { reference: { '@block/use_lazy': './missing.templates.json#label' } },
            },
          },
        },
      }),
    ).toEqual({
      svc: [
        '/templates/blocks/card/reference References missing template file "@frames/svc/missing.templates.json"',
      ],
    });
  });

  test('reports a lazy use in a workflow', async () => {
    expect(
      await issues({
        '@frames/svc/index.frame.json': VIEW,
        '@frames/svc/cards.templates.json': CARDS,
        '@frames/svc/svc.workflows.json': {
          workflows: {
            greet: {
              title: 'Greet',
              enabled: true,
              schedule: { every: '5m' },
              execute: { steps: [{ '@expr/use_lazy': './cards.templates.json#/expr/greeting' }] },
            },
          },
        },
      }),
    ).toEqual({
      '@frames/svc/svc.workflows.json': [
        '/workflows/greet/execute/steps/0 A workflow cannot use @block/use_lazy or @expr/use_lazy. Use @block/use or @expr/use.',
      ],
    });
  });

  test('reports the missing template files of the guides of an overlaid workflows file', async () => {
    const workflow = (guide: AuthoredWorkflowDefinition['guide']): AuthoredWorkflowDefinition => ({
      title: 'Greet',
      enabled: true,
      schedule: { every: '5m' },
      execute: { steps: [{ '@expr/literal': 'hello' }] },
      guide,
    });
    const files = {
      '@frames/svc/index.frame.json': VIEW,
      '@frames/svc/svc.workflows.json': {
        workflows: {
          used: workflow({ use: './absent_guide.templates.json#/block/guide' }),
          written: workflow(
            'Read the card.\n```block\n{"@block/use_lazy":"./absent_cell.templates.json#/block/card"}\n```',
          ),
        },
      },
    };
    const missing = async (overlay: Record<string, FrameFixtureFile>) =>
      (await issues({ ...files, ...overlay }))['@frames/svc/svc.workflows.json'];
    const expected = [
      '/workflows/used/guide/use References missing template file "@frames/svc/absent_guide.templates.json"',
      '/workflows/written/guide References missing template file "@frames/svc/absent_cell.templates.json"',
    ];

    expect({
      base: await missing({}),
      overlaid: await missing({
        '@frames/svc/svc.workflows.overrides.json': {
          workflows: { used: { title: 'Renamed' }, written: { title: 'Renamed' } },
        },
      }),
    }).toEqual({ base: expected, overlaid: expected });
  });
});
