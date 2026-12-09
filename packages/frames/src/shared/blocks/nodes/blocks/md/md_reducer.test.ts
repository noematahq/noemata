import { Subject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import { type FrameResolver } from '../../../../db/frame_resolver.ts';
import {
  contextDocument,
  createTemplateRegistry,
  TEMPLATE_REGISTRY_KEY,
} from '../../../../templates/template_registry.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';
import { templatesDocumentKind } from '../../../../templates/templates_document_kind.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { applyFenceContext, cellBlock } from './md_reducer.ts';
import { NOTEBOOK_PATH_KEY } from './use_notebook_cell_scope.ts';

const DEFAULTS = { text: '', size: 'md', cells: true };

/** The scope of a cell with no file under `@frames/`, as in the notebook panel. */
const NO_SCOPE = { path: null, templateRegistry: null };

const CELL_SOURCE = '{ "@block/md": "inner cell" }';
const WITH_BLOCK = ['Intro.', '', '```block', CELL_SOURCE, '```', '', 'Outro.'].join('\n');

/**
 * The cell outputs an `@element/md` carries, unwrapped from the `@element/lazy`
 * boundary every cell is deferred behind. These engines seed no viewport, so
 * cells render eagerly and `children` is the cell itself.
 */
function cellOutputs(md: SnapshotNode): SnapshotNode[] {
  const cells = (md.props as { children: SnapshotNode[] }).children;
  return cells.map((lazy) => {
    expect(lazy.type).toBe('@element/lazy');
    return (lazy.props as { children: SnapshotNode }).children;
  });
}

describe('@block/md', () => {
  test('renders string shorthand', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, { '@block/md': '# Hello' });
    expect(snapshot.root!.type).toBe('@element/md');
    expect(snapshot.root!.props).toEqual({ text: '# Hello', size: 'md', cells: true });
    engine.dispose();
  });

  test('resolves frame link placeholders from context values', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { ServiceName: { '@expr/literal': 'GET /api' } },
        '@block/md': {
          text: 'Open [the service](frame:services/{ServiceName}) or [all](frame:services), not [missing](frame:hosts/{HostName}).',
        },
      },
    });
    expect((snapshot.root!.props as { text: string }).text).toBe(
      'Open [the service](frame:services/GET%20%2Fapi) or [all](frame:services), not missing.',
    );
    engine.dispose();
  });

  test('binds extend for its frame links and cells', async () => {
    const engine = await createTestEngine();
    const text = [
      'Open [the service](frame:services/{ServiceName}).',
      '```block',
      '{ "@block/md": { "@expr/get": "Label" } }',
      '```',
    ].join('\n');
    const snapshot = await renderAndSettle(engine, {
      '@block/md': {
        text,
        extend: {
          ServiceName: { '@expr/literal': 'checkout' },
          Label: { '@expr/handlebars': 'Service {{ServiceName}}' },
        },
      },
    });
    const md = snapshot.root!;
    expect((md.props as { text: string }).text.split('\n')[0]).toBe(
      'Open [the service](frame:services/checkout).',
    );
    expect(cellOutputs(md).map((cell) => cell.props)).toEqual([
      { text: 'Service checkout', size: 'md', cells: false },
    ]);
    engine.dispose();
  });

  test('renders object props', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/md': { text: '**bold**' },
    });
    expect(snapshot.root!.props).toEqual({ text: '**bold**', size: 'md', cells: true });
    engine.dispose();
  });

  test('carries an authored size', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/md': { text: 'small print', size: 'sm' },
    });
    expect(snapshot.root!.props).toEqual({ text: 'small print', size: 'sm', cells: true });
    engine.dispose();
  });

  test('renders expression shorthand via @expr/literal', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/md': { '@expr/literal': '> quote' },
    });
    expect(snapshot.root!.props).toEqual({ text: '> quote', size: 'md', cells: false });
    engine.dispose();
  });

  test('uses default for missing text', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/md': '',
    });
    expect(snapshot.root!.props).toEqual(DEFAULTS);
    engine.dispose();
  });

  test('carries the full text and a reduced child per ```block fence', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': { direction: 'column', items: [{ '@block/md': WITH_BLOCK }] },
    });

    const md = (snapshot.root!.props!.children as SnapshotNode[])[0];
    expect(md.type).toBe('@element/md');
    expect((md.props as { text: string }).text).toBe(WITH_BLOCK);

    const cells = cellOutputs(md);
    expect(cells.map((cell) => cell.type)).toEqual(['@element/md']);
    expect(cells[0].props).toEqual({ text: 'inner cell', size: 'md', cells: true });
    engine.dispose();
  });

  test('carries leading frontmatter through — stripping is a read-mode concern', async () => {
    const engine = await createTestEngine();
    const text = ['---', "title: 'Doc'", '---', '', '# Body'].join('\n');
    const snapshot = await renderAndSettle(engine, { '@block/md': text });
    expect((snapshot.root!.props as { text: string }).text).toBe(text);
    engine.dispose();
  });

  test('an invalid cell source reduces to an error block', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': {
        direction: 'column',
        items: [{ '@block/md': '```block\nnot json\n```' }],
      },
    });
    const md = (snapshot.root!.props!.children as SnapshotNode[])[0];
    const cells = cellOutputs(md);
    expect(cells).toHaveLength(1);
    expect(cells[0].type).toBe('@element/md');
    expect((cells[0].props as { text: string }).text).toMatch(/Invalid block/);
    engine.dispose();
  });

  test('a fence carrying time-window metadata still reduces its cell', async () => {
    const engine = await createTestEngine();
    const text = [
      '```block from="2026-06-01T00:00:00Z" to="2026-06-01T01:00:00Z"',
      CELL_SOURCE,
      '```',
    ].join('\n');
    const snapshot = await renderAndSettle(engine, {
      '@block/stack': { direction: 'column', items: [{ '@block/md': text }] },
    });
    const md = (snapshot.root!.props!.children as SnapshotNode[])[0];
    expect(cellOutputs(md)[0].props).toEqual({ text: 'inner cell', size: 'md', cells: true });
    engine.dispose();
  });

  test('reuses unchanged cell blocks across reduces — one changed cell re-resolves alone', async () => {
    // A counting cell block: each run means the engine re-resolved that cell. The
    // nested `marks` array is the real-cell shape that defeats the engine's
    // shallow prop compare unless the reducer keeps a stable identity.
    const runs = { count: 0 };
    const probe = createBlockToElementReducer(() => {
      runs.count += 1;
      return { '@element/md': { text: 'probe', size: 'md' as const, cells: true } };
    });
    const engine = await createTestEngine({ '@block/probe': probe });

    const notebook = (versions: readonly number[]) =>
      block(
        '@block/md',
        versions
          .map((v, i) =>
            ['```block', JSON.stringify({ '@block/probe': { marks: [{ y: i }], v } }), '```'].join(
              '\n',
            ),
          )
          .join('\n\n'),
      );

    engine.render(notebook([0, 0, 0, 0, 0]));
    await engine.waitUntilSettled();
    expect(runs.count).toBe(5); // initial resolve of all five cells

    runs.count = 0;
    engine.render(notebook([0, 0, 0, 0, 0])); // identical document
    await engine.waitUntilSettled();
    expect(runs.count).toBe(0); // nothing changed → nothing re-resolves

    runs.count = 0;
    engine.render(notebook([0, 0, 1, 0, 0])); // only the middle cell changed
    await engine.waitUntilSettled();
    expect(runs.count).toBe(1); // and only it re-resolves

    engine.dispose();
  });

  test('two byte-identical cells share one block without collapsing positions', async () => {
    // Same content → same cell render key → one shared block object across both
    // positions. The engine still keys children positionally, so both cells must
    // resolve independently (not collapse to one), and a prose-only edit must skip
    // both.
    const runs = { count: 0 };
    const probe = createBlockToElementReducer(() => {
      runs.count += 1;
      return { '@element/md': { text: 'probe', size: 'md' as const, cells: true } };
    });
    const engine = await createTestEngine({ '@block/probe': probe });

    const dup = ['```block', JSON.stringify({ '@block/probe': { marks: [{ y: 1 }] } }), '```'].join(
      '\n',
    );
    const notebook = (trailingProse: string) =>
      block('@block/md', [dup, dup].join('\n\n') + trailingProse);

    engine.render(notebook(''));
    await engine.waitUntilSettled();
    expect(runs.count).toBe(2); // two positions, each resolved once — not collapsed

    runs.count = 0;
    engine.render(notebook('\n\na prose edit')); // cells byte-identical; only prose changed
    await engine.waitUntilSettled();
    expect(runs.count).toBe(0); // both reuse their cached block

    engine.dispose();
  });
});

describe('applyFenceContext', () => {
  const body = block('@block/md', 'hi');

  test('returns the body unchanged when the fence has no frame or window', () => {
    expect(applyFenceContext(body, {})).toEqual(body);
    expect(applyFenceContext(body, { title: 'just a title' })).toEqual(body);
  });

  test('binds the referenced frame as a frame id', () => {
    expect(applyFenceContext(body, { frame: 'services/checkout' })).toEqual({
      '@block/context': { frame: { frame_id: 'services/checkout' }, block: body },
    });
  });

  test('a segment-encoded fence frame is bound verbatim, not re-encoded', () => {
    const instanceId = 'services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder';
    expect(applyFenceContext(body, { frame: instanceId })).toEqual({
      '@block/context': { frame: { frame_id: instanceId }, block: body },
    });
  });

  test('pins the window from from/to (to optional)', () => {
    expect(applyFenceContext(body, { from: 'A', to: 'B' })).toEqual({
      '@block/context': { timerange: { from: 'A', to: 'B' }, block: body },
    });
    expect(applyFenceContext(body, { from: 'A' })).toEqual({
      '@block/context': { timerange: { from: 'A' }, block: body },
    });
  });

  test('combines a frame and a window', () => {
    expect(applyFenceContext(body, { frame: 'f', from: 'A', to: 'B' })).toEqual({
      '@block/context': {
        frame: { frame_id: 'f' },
        timerange: { from: 'A', to: 'B' },
        block: body,
      },
    });
  });
});

describe('cellBlock — ```sql', () => {
  test('reduces a SQL cell to a @block/table over the query, deferred', () => {
    expect(
      cellBlock({ source: 'SELECT count() FROM spans', lang: 'sql', meta: {} }, NO_SCOPE),
    ).toEqual({
      '@block/lazy': {
        block: { '@block/table': { from: { query: 'SELECT count() FROM spans' }, height: 'auto' } },
      },
    });
  });

  test('defers the fence context too, so an offscreen cell resolves no frame', () => {
    expect(
      cellBlock(
        {
          source: 'SELECT count() FROM spans',
          lang: 'sql',
          meta: { frame: 'services/checkout', from: 'A', to: 'B' },
        },
        NO_SCOPE,
      ),
    ).toEqual({
      '@block/lazy': {
        block: {
          '@block/context': {
            frame: { frame_id: 'services/checkout' },
            timerange: { from: 'A', to: 'B' },
            block: {
              '@block/table': { from: { query: 'SELECT count() FROM spans' }, height: 'auto' },
            },
          },
        },
      },
    });
  });

  test('reduces an empty SQL cell to a hint', () => {
    const reduced = cellBlock({ source: '   \n', lang: 'sql', meta: {} }, NO_SCOPE) as {
      '@block/lazy': { block: { '@block/md': string } };
    };
    expect(reduced['@block/lazy'].block['@block/md']).toMatch(/Empty SQL/);
  });
});

describe('cellBlock — ```block in a file', () => {
  const source = JSON.stringify({
    '@block/column': [
      { '@block/use': './cards.templates.json#/block/summary' },
      { '@block/use': '#/block/local' },
      {
        '@block/link': { route: { route: './containers/{ContainerName}', text: 'open' } },
      },
      { '@block/table': { from: { '@expr/from_csv': { file: '../shared/rows.csv' } } } },
    ],
  });
  const cell = { source, lang: 'block' as const, meta: {} };

  test('resolves relative references against the file and keeps local template refs', () => {
    expect(cellBlock(cell, { path: '@frames/docker/notes.md', templateRegistry: null })).toEqual({
      '@block/lazy': {
        block: {
          '@block/column': [
            { '@block/use': '@frames/docker/cards.templates.json#/block/summary' },
            { '@block/use': '#/block/local' },
            {
              '@block/link': {
                route: { route: 'docker/containers/{ContainerName}', text: 'open' },
              },
            },
            { '@block/table': { from: { '@expr/from_csv': { file: '@frames/shared/rows.csv' } } } },
          ],
        },
      },
    });
  });

  test('leaves references as authored without a file', () => {
    expect(cellBlock(cell, NO_SCOPE)).toEqual({ '@block/lazy': { block: JSON.parse(source) } });
  });

  test("publishes the notebook's template registry to the cell", () => {
    const templateRegistry = createTemplateRegistry({
      path: '@frames/docker/notes.md',
      definition: {},
    });
    const reduced = cellBlock(
      { source: CELL_SOURCE, lang: 'block', meta: { frame: 'docker' } },
      { path: '@frames/docker/notes.md', templateRegistry },
    );
    expect(reduced).toEqual({
      '@block/lazy': {
        block: {
          '@block/context': {
            extend: { _templateRegistry: { '@expr/literal': templateRegistry } },
            block: {
              '@block/context': {
                frame: { frame_id: 'docker' },
                block: { '@block/md': 'inner cell' },
              },
            },
          },
        },
      },
    });
  });

  test('reports a path that leaves the workspace in place of the cell', () => {
    const reduced = cellBlock(
      { source: '{ "@block/use": "../../x.templates.json#/block/a" }', lang: 'block', meta: {} },
      { path: '@frames/notes.md', templateRegistry: null },
    ) as { '@block/lazy': { block: { '@block/md': string } } };
    expect(reduced['@block/lazy'].block['@block/md']).toMatch(
      /Invalid block.*escapes the workspace/,
    );
  });
});

describe('@block/md cells in computed text', () => {
  const SQL = 'SELECT count() FROM spans';
  const FENCES = ['```block', CELL_SOURCE, '```', '', '```sql', SQL, '```'].join('\n');

  /** Renders `md` in a column and returns its element and the queries the engine ran. */
  async function renderMd(md: Block): Promise<{ md: SnapshotNode; queries: QueryFragment[] }> {
    const queries: QueryFragment[] = [];
    const runtime = createMockFrameRuntime({
      engine: {
        query: async (query) => {
          queries.push(query);
          return [];
        },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime);
    const snapshot = await renderAndSettle(engine, {
      '@block/column': { items: [md] },
    });
    engine.dispose();
    return { md: (snapshot.root!.props!.children as SnapshotNode[])[0], queries };
  }

  test('text from an expression renders block and sql fences as code and runs no query', async () => {
    const { md, queries } = await renderMd({
      '@block/md': { text: { '@expr/literal': FENCES }, size: 'sm' },
    });
    expect(md.props).toEqual({ text: FENCES, size: 'sm', cells: false });
    expect(queries).toEqual([]);
  });

  test('expression shorthand renders no cells', async () => {
    const { md } = await renderMd({ '@block/md': { '@expr/literal': FENCES } });
    expect(md.props).toEqual({ text: FENCES, size: 'md', cells: false });
  });

  test('literal text renders cells', async () => {
    const { md, queries } = await renderMd({ '@block/md': { text: FENCES } });
    expect((md.props as { cells: boolean }).cells).toBe(true);
    expect(cellOutputs(md).map((cell) => cell.type)).toEqual([
      '@element/md',
      '@element/inspectable',
    ]);
    expect(queries.length).toBeGreaterThan(0);
  });
});

describe('@block/md in a notebook', () => {
  test("loads the notebook's template files and resolves a cell's relative ref to them", async () => {
    const templates = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: { blocks: { label: { reference: { '@block/md': 'from the template' } } } },
      }),
      { path: '@frames/docker/cards.templates.json', cached: testInterning.cached },
    );
    const requested: string[] = [];
    const runtime = createMockFrameRuntime();
    const resolver: FrameResolver = {
      ...frameRuntimeResolver(runtime),
      resolveNotebook: async (path) => {
        requested.push(path);
        return {
          contextDocuments: [
            contextDocument(templates.path, templates.definition.templates, templates),
          ],
        };
      },
    };
    const engine = await createTestEngine(undefined, undefined, undefined, runtime, resolver);
    const text = [
      '```block',
      '{ "@block/use": "./cards.templates.json#/block/label" }',
      '```',
    ].join('\n');

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { [NOTEBOOK_PATH_KEY]: { '@expr/literal': '@frames/docker/notes.md' } },
        block: { '@block/md': text },
      },
    });

    // The reducer asks again when it resumes; the store's resolver caches the answer.
    expect([...new Set(requested)]).toEqual(['@frames/docker/notes.md']);
    const [cell] = cellOutputs(snapshot.root!);
    expect(cell.props).toEqual({ text: 'from the template', size: 'md', cells: true });
    engine.dispose();
  });
});

describe('@block/md file', () => {
  test("renders the file's text and resolves a cell's relative ref against the file", async () => {
    const templates = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: { blocks: { label: { reference: { '@block/md': 'from the template' } } } },
      }),
      { path: '@frames/docker/cards.templates.json', cached: testInterning.cached },
    );
    const requested: string[] = [];
    const runtime = createMockFrameRuntime();
    const text = [
      'Intro.',
      '',
      '```block',
      '{ "@block/use": "./cards.templates.json#/block/label" }',
      '```',
    ].join('\n');
    const resolver: FrameResolver = {
      ...frameRuntimeResolver(runtime),
      readFile: async (path) => {
        requested.push(`read ${path}`);
        return { string: text };
      },
      resolveNotebook: async (path) => {
        requested.push(`notebook ${path}`);
        return {
          contextDocuments: [
            contextDocument(templates.path, templates.definition.templates, templates),
          ],
        };
      },
    };
    const engine = await createTestEngine(undefined, undefined, undefined, runtime, resolver);

    const snapshot = await renderAndSettle(engine, {
      '@block/md': { file: '@frames/docker/guide.md', size: 'sm' },
    });

    expect([...new Set(requested)].sort()).toEqual([
      'notebook @frames/docker/guide.md',
      'read @frames/docker/guide.md',
    ]);
    expect(snapshot.root!.type).toBe('@element/md');
    expect(snapshot.root!.props).toMatchObject({ text, size: 'sm', cells: true });
    const [cell] = cellOutputs(snapshot.root!);
    expect(cell.props).toEqual({ text: 'from the template', size: 'md', cells: true });
    engine.dispose();
  });
});

test('@block/md retries a failed file read when the file changes', async () => {
  const runtime = createMockFrameRuntime();
  const changes = new Subject<ReadonlySet<string>>();
  let exists = false;
  const errors: unknown[] = [];
  const engine = await createTestEngine(
    undefined,
    undefined,
    (error) => errors.push(error),
    runtime,
    {
      ...frameRuntimeResolver(runtime),
      fileChanges$: changes,
      readFile: async () => {
        if (!exists) {
          throw new Error('missing');
        }
        return { string: '# Restored' };
      },
      resolveNotebook: async () => ({ contextDocuments: [] }),
    },
  );
  const failed = await renderAndSettle(engine, { '@block/md': { file: '@frames/docs/guide.md' } });
  expect(failed.errorCount).toBe(1);

  exists = true;
  changes.next(new Set(['@frames/docs/guide.md']));
  await engine.waitUntilSettled();

  const restored = engine.buildSnapshot();
  expect(restored.errorCount).toBe(0);
  expect(restored.root!.props).toEqual({ text: '# Restored', size: 'md', cells: true });
  expect(errors).toHaveLength(1);
  engine.dispose();
});

describe('@block/md file in a page', () => {
  /** Renders `@block/md { file }` under a context whose registry holds a page-local template. */
  async function renderFile(
    files: Record<string, string>,
    templateFiles: MergedDocument<'templates_file_definition'>[],
  ) {
    const runtime = createMockFrameRuntime();
    const reads: string[] = [];
    const resolver: FrameResolver = {
      ...frameRuntimeResolver(runtime),
      readFile: async (path) => {
        reads.push(path);
        const text = files[path];
        if (text === undefined) {
          throw new Error(`no file ${path}`);
        }
        return { string: text };
      },
      resolveNotebook: async () => ({
        contextDocuments: templateFiles.map((templates) =>
          contextDocument(templates.path, templates.definition.templates, templates),
        ),
      }),
    };
    const pageRegistry = createTemplateRegistry({
      path: '@frames/docs/index.page.json',
      definition: {
        templates: { blocks: { local: { reference: { '@block/md': 'page local' } } } },
      },
    });
    const engine = await createTestEngine(undefined, undefined, undefined, runtime, resolver);
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { [TEMPLATE_REGISTRY_KEY]: { '@expr/literal': pageRegistry } },
        block: { '@block/md': { file: '@frames/docs/guide.md' } },
      },
    });
    engine.dispose();
    return { snapshot, reads };
  }

  test('a separate Markdown file cannot use the page private templates', async () => {
    const external = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: { blocks: { label: { reference: { '@block/md': 'external' } } } },
      }),
      { path: '@frames/docs/cards.templates.json', cached: testInterning.cached },
    );
    const text = [
      '```block',
      '{ "@block/use": "./cards.templates.json#/block/label" }',
      '```',
      '',
      '```block',
      '{ "@block/use": "#/block/local" }',
      '```',
    ].join('\n');

    const { snapshot } = await renderFile({ '@frames/docs/guide.md': text }, [external]);

    expect(snapshot.errorCount).toBeGreaterThan(0);
    expect(cellOutputs(snapshot.root!)[0].props).toEqual({
      text: 'external',
      size: 'md',
      cells: true,
    });
  });

  test('resolves a relative file in Markdown nested in a cell against the Markdown file', async () => {
    const nested = ['```block', '{ "@block/md": { "file": "./other.md" } }', '```'].join('\n');
    const text = ['```block', JSON.stringify({ '@block/md': nested }), '```'].join('\n');

    const { reads } = await renderFile(
      { '@frames/docs/guide.md': text, '@frames/docs/other.md': 'other' },
      [],
    );

    expect([...new Set(reads)].sort()).toEqual(['@frames/docs/guide.md', '@frames/docs/other.md']);
  });
});
