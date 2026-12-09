import { expect, test, onTestFinished } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import { createMockFrameRuntime } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../blocks/nodes/testing/create_test_engine.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { templatesDocumentKind } from './templates_document_kind.ts';
import {
  contextDocument,
  createTemplateRegistry,
  extendTemplateRegistry,
} from './template_registry.ts';

const PAGE = '@frames/home.page.json';
const LIBRARY = '@frames/shared.templates.json';
const privateTemplates = {
  blocks: { label: { reference: { '@block/text': 'private' } } },
  expressions: { value: { reference: { '@expr/literal': 'private' } } },
} as const;

function page() {
  return documentFromDefinition(
    pageDocumentKind,
    { title: 'Home', page: { '@block/fragment': null }, templates: privateTemplates },
    { path: PAGE },
  );
}

test('only the declaring file can look up registered private helpers, including after a lazy extension', () => {
  const root = page();
  const library = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({ templates: {} }),
    { path: LIBRARY, cached: testInterning.cached },
  );
  const parent = createTemplateRegistry(root);
  const registry = extendTemplateRegistry(parent, [
    contextDocument(LIBRARY, library.definition.templates, library),
  ]);
  expect(registry.get('#/block/label')).toEqual(privateTemplates.blocks.label);
  expect(registry.get(`${PAGE}#/expr/value`)).toEqual(privateTemplates.expressions.value);
  for (const scoped of [parent.forFile(LIBRARY), registry.forFile(LIBRARY)]) {
    expect(() => scoped.get(`${PAGE}#/block/label`)).toThrow('are private to that file');
    expect(() => scoped.has(`${PAGE}#/expr/value`)).toThrow('are private to that file');
  }
});

test.each(['@block/use', '@block/use_lazy'] as const)(
  '%s rejects a library reaching back into its already loaded page',
  async (use) => {
    const root = page();
    const library = MergedDocument.fromText(
      templatesDocumentKind,
      JSON.stringify({
        templates: {
          blocks: {
            back: { reference: { [use]: `${PAGE}#/block/label` } as Block },
          },
        },
      }),
      { path: LIBRARY, cached: testInterning.cached },
    );
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      createMockFrameRuntime({
        document: root,
        contextDocuments: [contextDocument(LIBRARY, library.definition.templates, library)],
      }),
    );
    onTestFinished(() => {
      engine.dispose();
    });
    const snapshot = await renderAndSettle(engine, { [use]: `${LIBRARY}#/block/back` } as Block);
    expect(snapshot.errorCount).toBeGreaterThan(0);
    expect(JSON.stringify(snapshot)).toContain('are private to that file');
  },
);

test('a library body uses its own helpers while parameters use the page helpers', async ({
  onTestFinished,
}) => {
  const root = page();
  const library = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        expressions: { value: { reference: { '@expr/literal': 'shared' } } },
        blocks: {
          label: {
            partial: {
              parameters: { type: 'object', properties: { value: { type: 'string' } } },
              template: {
                '@block/context': {
                  extend: { shared: { '@expr/use': '#value' } },
                  block: {
                    '@block/text': { text: { '@expr/handlebars': '{{value}} / {{shared}}' } },
                  },
                },
              },
            },
          },
        },
      },
    }),
    { path: LIBRARY, cached: testInterning.cached },
  );
  const engine = await createTestEngine(
    undefined,
    undefined,
    undefined,
    createMockFrameRuntime({
      document: root,
      contextDocuments: [contextDocument(LIBRARY, library.definition.templates, library)],
    }),
  );
  onTestFinished(() => {
    engine.dispose();
  });
  const snapshot = await renderAndSettle(engine, {
    '@block/use': {
      ref: `${LIBRARY}#/block/label`,
      params: { value: { '@expr/use': '#value' } },
    },
  });
  expect({ errors: snapshot.errorCount, props: snapshot.root?.props }).toMatchObject({
    errors: 0,
    props: { text: 'private / shared' },
  });
});

test.each(['@block/use', '@block/use_lazy'] as const)(
  'validation rejects private cross-file %s references',
  async (use) => {
    const fixture = await createFrameFixture({
      '@frames/home.frame.json': { view: { tables: {} } },
      '@frames/other.frame.json': { view: { tables: {} } },
      [PAGE]: { title: 'Home', page: { '@block/fragment': null }, templates: privateTemplates },
      '@frames/other.page.json': {
        title: 'Other',
        page: { [use]: `${PAGE}#/block/label` } as Block,
      },
    });
    const store = fixture.store();
    onTestFinished(() => store.dispose());
    const errors = serializeDiagnosticsById((await store.validateAll()).diagnostics.errors);
    expect(errors).toEqual({ other: [expect.stringContaining('are private to that file')] });
    await expect(store.resolveTemplateFile(PAGE)).rejects.toThrow('are private to that file');
  },
);

test('the eager closure rejects a library referring back to the root page', async ({
  onTestFinished,
}) => {
  const fixture = await createFrameFixture({
    '@frames/home.frame.json': { view: { tables: {} } },
    '@frames/other.frame.json': { view: { tables: {} } },
    [PAGE]: {
      title: 'Home',
      page: { '@block/use': `${LIBRARY}#back` },
      templates: privateTemplates,
    },
    [LIBRARY]: {
      templates: { blocks: { back: { reference: { '@block/use': `${PAGE}#label` } } } },
    },
  });
  const store = fixture.store();
  onTestFinished(() => store.dispose());
  await expect(store.getTemplateRegistry('home')).rejects.toThrow('are private to that file');
});

test('the shared catalog ignores private files, including malformed ones', async ({
  onTestFinished,
}) => {
  const fixture = await createFrameFixture({
    '@frames/home.frame.json': { view: { tables: {} } },
    '@frames/other.frame.json': { view: { tables: {} } },
    [LIBRARY]: { templates: privateTemplates },
    ...Object.fromEntries(
      ['frame', 'page', 'workflows', 'resources', 'connectors'].map((kind) => [
        `@frames/private.${kind}.json`,
        '{broken',
      ]),
    ),
  });
  const store = fixture.store();
  onTestFinished(() => store.dispose());
  const listing = await store.listTemplates({ paths: null, owner: null });
  expect({ refs: listing.entries.map(({ ref }) => ref), errors: [...listing.errors] }).toEqual({
    refs: [`${LIBRARY}#/block/label`, `${LIBRARY}#/expr/value`],
    errors: [],
  });
});

test('workflow overlays merge private templates and resolve local workflow uses', async ({
  onTestFinished,
}) => {
  const file = '@frames/checks.workflows.json';
  const fixture = await createFrameFixture({
    [file]: {
      workflows: { run: { title: 'Run', enabled: true, schedule: false, use: '#check' } },
      templates: {
        workflows: { check: { reference: { execute: { steps: [{ '@expr/use': '#value' }] } } } },
        expressions: { value: { reference: { '@expr/literal': 'base' } } },
      },
    },
    '@frames/checks.workflows.overrides.json': {
      templates: { expressions: { value: { reference: { '@expr/literal': 'overlaid' } } } },
    },
    '@frames/other.workflows.json': {
      workflows: {
        run: {
          title: 'Other',
          enabled: true,
          schedule: false,
          use: './checks.workflows.json#check',
        },
      },
    },
  });
  const store = fixture.store();
  onTestFinished(() => store.dispose());
  const listing = await store.listWorkflows();
  expect(
    listing.entries.map(({ path, resolved }) => ({
      path,
      execute: resolved.definition.execute,
      helpers: resolved.definition.template_sources,
    })),
  ).toEqual([
    {
      path: file,
      execute: { steps: [{ '@expr/use': `${file}#value` }] },
      helpers: [
        {
          file_id: file,
          templates: {
            workflows: {
              check: { reference: { execute: { steps: [{ '@expr/use': `${file}#value` }] } } },
            },
            expressions: { value: { reference: { '@expr/literal': 'overlaid' } } },
          },
        },
      ],
    },
  ]);
  expect(
    [...listing.errors].map(([path, errors]) => ({
      path,
      messages: errors.map(({ message }) => message),
    })),
  ).toEqual([
    {
      path: '@frames/other.workflows.json',
      messages: [expect.stringContaining('are private to that file')],
    },
  ]);
});
