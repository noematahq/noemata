import { afterEach, describe, expect, it } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { authoredExpression } from '../testing/predicate_text.ts';
import { createFrameFixture, type FrameFixtureFile } from '../testing/frame_fixture.ts';
import { diagnosticIds, serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import type { FrameStore } from './frame_store.ts';

const stores: FrameStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    store.dispose();
  }
});
async function create(files: Record<string, FrameFixtureFile>) {
  const workspace = await createFrameFixture(files);
  const store = workspace.store();
  stores.push(store);
  return store;
}
const frame = { view: { tables: {} } };
const page = (ref: string) => ({ title: 'Home', page: { '@block/use': ref } });
const template = (text: string) => ({
  templates: { blocks: { note: { reference: { '@block/md': text } } } },
});
/** A view with one table whose scalar names the file that declared it. */
const view = (marker: string) => ({
  view: { tables: { logs: { table: { from: 'otel_logs', with: { Marker: `'${marker}'` } } } } },
});
const importing = (id: string) => ({
  view: { imports: { [id]: { tables: ['logs'] } }, tables: {} },
});

/** The file paths of the template sources a resolved route reads. */
async function templateSources(store: FrameStore, route: string) {
  const resolved = await store.resolveView(route);
  return {
    local: resolved.page.document.local,
    sources: resolved.page.contextDocuments.flatMap((source) =>
      source.document.sourceDocuments().map((doc) => doc.path),
    ),
  };
}

/** The `Marker` scalar of the `logs` table a route's view compiles. */
async function markerOf(store: FrameStore, route: string) {
  const {
    page: { invocation: compiled },
  } = await store.resolveView(route);
  const scalar = compiled.parameterized.relations.get('logs')?.scalars.get('Marker');
  return scalar !== undefined && 'expression' in scalar
    ? authoredExpression(scalar.expression)
    : undefined;
}

/** Groups machine-local dependency diagnostics by document id. */
async function localDependencies(store: FrameStore) {
  const { diagnostics } = await store.validateAll();
  return serializeDiagnosticsById(
    diagnostics.errors.filter(({ message }) => message.includes('machine-local dependency')),
  );
}

describe('a `.local` token in a file name', () => {
  it('names no overlay and no local file', async () => {
    const store = await create({
      '@frames/index.frame.json': frame,
      '@frames/index.page.json': page('./helpers.templates.json#note'),
      '@frames/index.page.local.json': { title: 'Personal' },
      '@frames/helpers.templates.json': template('shared'),
      '@frames/helpers.templates.local.json': template('personal'),
      // A frame named `mine.local`, which is a shared file.
      '@frames/mine.local.frame.json': frame,
    });
    expect({
      ...(await templateSources(store, 'index')),
      title: (await store.resolveView('index')).title,
      named: (await store.resolveView('mine.local')).page.document.local,
      sharedStoreHasIt: (await store.shared.resolveView('mine.local')).matchedPath,
    }).toEqual({
      local: false,
      sources: ['@frames/helpers.templates.json'],
      title: 'Home',
      named: false,
      sharedStoreHasIt: 'mine.local',
    });
    expect((await store.validateAll()).ok).toBe(true);
  });
});

describe('a file in a local directory', () => {
  it('uses shared and local templates, and an `.overrides` beside it is local too', async () => {
    const store = await create({
      '@frames/ben.local/index.frame.json': frame,
      '@frames/ben.local/index.page.json': {
        title: 'Mine',
        page: {
          '@block/stack': {
            direction: 'column',
            items: [
              { '@block/use': '../helpers.templates.json#note' },
              { '@block/use': './mine.templates.json#note' },
            ],
          },
        },
      },
      '@frames/ben.local/mine.templates.json': template('mine'),
      '@frames/ben.local/mine.templates.overrides.json': template('mine, overridden'),
      '@frames/helpers.templates.json': template('shared'),
    });
    const resolved = await templateSources(store, 'ben.local');
    expect({ local: resolved.local, sources: [...resolved.sources].sort() }).toEqual({
      local: true,
      sources: [
        '@frames/ben.local/mine.templates.json',
        '@frames/ben.local/mine.templates.overrides.json',
        '@frames/helpers.templates.json',
      ],
    });
    expect((await store.validateAll()).ok).toBe(true);
    // The shared store has no route for a local path.
    await expect(store.shared.resolveView('ben.local')).rejects.toThrow('not found');
  });

  it('imports shared and local views', async () => {
    const store = await create({
      '@frames/views/base.frame.json': view('shared'),
      '@frames/.local/views/base.frame.json': view('local'),
      '@frames/ben.local/mine.frame.json': importing('views/base'),
      '@frames/svc/.local/notes.frame.json': importing('.local/views/base'),
    });
    expect({
      sharedView: await markerOf(store, 'ben.local/mine'),
      localView: await markerOf(store, 'svc/.local/notes'),
    }).toEqual({
      sharedView: q.cached.syntax.expression("'shared'"),
      localView: q.cached.syntax.expression("'local'"),
    });
    expect((await store.validateAll()).ok).toBe(true);
  });
});

describe('a store without local files', () => {
  it('refuses to read a file in a local directory', async () => {
    const store = await create({
      '@frames/index.frame.json': frame,
      '@frames/data.csv': 'value\n1\n',
      '@frames/.local/data.csv': 'value\n2\n',
    });
    expect({
      shared: await store.shared.read('@frames/data.csv'),
      local: await store.read('@frames/.local/data.csv'),
    }).toEqual({ shared: { string: 'value\n1\n' }, local: { string: 'value\n2\n' } });
    await expect(store.shared.read('@frames/.local/data.csv')).rejects.toThrow(
      'Shared definition references machine-local dependency "@frames/.local/data.csv"',
    );
  });
});

describe('an inherited route under a local frame', () => {
  const files = {
    '@frames/+/details/index.frame.json': frame,
    '@frames/+/details/index.page.json': { title: 'Details', page: { '@block/md': 'details' } },
    '@frames/svc/index.frame.json': frame,
    '@frames/ben.local/index.frame.json': frame,
  };

  it('resolves, served by the shared layer files below `+`', async () => {
    const store = await create(files);
    const [local, shared] = await Promise.all([
      store.resolveView('ben.local/+/details'),
      store.resolveView('svc/+/details'),
    ]);
    expect({
      local: [local.page.route.frameId, local.page.document.path, local.title],
      shared: [shared.page.route.frameId, shared.page.document.path, shared.title],
    }).toEqual({
      local: ['ben.local/+/details', '@frames/+/details/index.page.json', 'Details'],
      shared: ['svc/+/details', '@frames/+/details/index.page.json', 'Details'],
    });
  });

  it('is a local dependency of a shared file, because its host is local', async () => {
    const store = await create({
      ...files,
      '@frames/index.frame.json': frame,
      '@frames/index.page.json': {
        title: 'Home',
        page: { '@block/link': { frame_id: 'ben.local/+/details' } },
      },
    });
    expect(await localDependencies(store)).toEqual({
      index: [
        '/page/@block~1link/frame_id Shared definition "@frames/index.page.json" references machine-local dependency "ben.local/+/details"',
      ],
    });
  });
});

describe('a shared file', () => {
  it('cannot import a view in a local directory', async () => {
    const store = await create({
      '@frames/ben.local/index.frame.json': view('local'),
      '@frames/svc/index.frame.json': importing('ben.local'),
    });
    await expect(store.resolveView('svc')).rejects.toThrow(
      'Shared definition "@frames/svc/index.frame.json" references machine-local dependency "ben.local"',
    );
    expect(diagnosticIds((await store.validateAll()).diagnostics.errors)).toEqual(['svc']);
  });

  it('cannot use a template in a local directory', async () => {
    const store = await create({
      '@frames/index.frame.json': frame,
      '@frames/index.page.json': page('./.local/private.templates.json#note'),
      '@frames/.local/private.templates.json': template('private'),
    });
    await expect(store.resolveView('index')).rejects.toThrow('machine-local dependency');
    const validation = await store.validateAll();
    expect(serializeDiagnosticsById(validation.diagnostics.errors)).toEqual({
      index: [
        '/page/@block~1use Shared definition "@frames/index.page.json" references machine-local dependency "@frames/.local/private.templates.json"',
      ],
    });
  });

  it('cannot reach a local template through a local root that uses it', async () => {
    const store = await create({
      '@frames/.local/mine/index.frame.json': frame,
      '@frames/.local/mine/index.page.json': page('../../helpers.templates.json#note'),
      '@frames/helpers.templates.json': {
        templates: {
          blocks: { note: { reference: { '@block/use': './.local/private.templates.json#note' } } },
        },
      },
      '@frames/.local/private.templates.json': template('private'),
    });
    await expect(store.resolveView('.local/mine')).rejects.toThrow('machine-local dependency');
  });

  it('cannot use a workflow template in a local directory', async () => {
    const store = await create({
      '@frames/index.frame.json': frame,
      '@frames/checks.workflows.json': {
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: false,
            use: { ref: './.local/library.templates.json#check' },
          },
        },
      },
      '@frames/.local/library.templates.json': {
        templates: {
          workflows: { check: { reference: { execute: { steps: [{ '@expr/literal': 1 }] } } } },
        },
      },
    });
    const { entries, errors } = await store.listWorkflows();
    expect({
      entries: entries.map((entry) => entry.ref),
      errors: [...errors].flatMap(([path, pathErrors]) =>
        pathErrors.map((error) => [path, error.message]),
      ),
    }).toEqual({
      entries: [],
      errors: [
        [
          '@frames/checks.workflows.json',
          'Shared definition references machine-local dependency "@frames/.local/library.templates.json"',
        ],
      ],
    });
  });

  it('cannot read a table or Markdown file, embed a route, or link to a route or file in a local directory', async () => {
    const references = {
      '@block/stack': {
        direction: 'column',
        items: [
          { '@block/table': { from: { '@expr/from_csv': './.local/data.csv' } } },
          { '@block/table': { from: { '@expr/from_json': { file: './ben.local/data.json' } } } },
          { '@block/frame': { route: 'ben.local', '@block/md': 'embedded' } },
          { '@block/context': { frame: 'ben.local', '@block/md': 'borrowed' } },
          { '@block/link': { route: { route: 'ben.local', text: 'go' } } },
          { '@block/link': { frame_id: '.local/notes' } },
          {
            '@block/tabs': {
              links: { items: [{ route: 'ben.local' }, { route: 'hosts' }], '@block/outlet': {} },
            },
          },
          { '@block/md': { file: './.local/guide.md' } },
          { '@block/link': { file: './.local/notes.frame.json' } },
          { '@block/link': { ref: { ref: './ben.local/checks.workflows.json#errors' } } },
          { '@block/table': { from: 't', row_trigger: { link: { file: './.local/rows.json' } } } },
          // Shared files, a shared route, and a param value that ends in `.local`.
          { '@block/table': { from: { '@expr/from_csv': './data.csv' } } },
          { '@block/md': { file: './guide.md' } },
          { '@block/table': { from: { '@expr/from_csv': './data.local.csv' } } },
          { '@block/link': { frame_id: 'hosts/macbook.local' } },
          { '@block/link': { file: './hosts/index.frame.json' } },
        ],
      },
    };
    const store = await create({
      '@frames/index.frame.json': frame,
      '@frames/index.page.json': JSON.stringify({ title: 'Home', page: references }),
      '@frames/hosts/{HostName}/index.frame.json': {
        view: { tables: {} },
        scope: { params: [{ HostName: 'HostName' }] },
      },
      '@frames/ben.local/index.frame.json': frame,
      // A local document may reference local and shared paths.
      '@frames/ben.local/index.page.json': JSON.stringify({ title: 'Mine', page: references }),
      '@frames/.local/notes.frame.json': frame,
    });
    const describe = (target: string) =>
      `Shared definition "@frames/index.page.json" references machine-local dependency "${target}"`;
    const items = '/page/@block~1stack/items';
    expect(await localDependencies(store)).toEqual({
      index: [
        `${items}/0/@block~1table/from/@expr~1from_csv ${describe('@frames/.local/data.csv')}`,
        `${items}/1/@block~1table/from/@expr~1from_json ${describe('@frames/ben.local/data.json')}`,
        `${items}/2/@block~1frame ${describe('ben.local')}`,
        `${items}/3/@block~1context/frame ${describe('ben.local')}`,
        `${items}/4/@block~1link/route ${describe('ben.local')}`,
        `${items}/5/@block~1link/frame_id ${describe('.local/notes')}`,
        `${items}/6/@block~1tabs/links/items/0/route ${describe('ben.local')}`,
        `${items}/7/@block~1md ${describe('@frames/.local/guide.md')}`,
        `${items}/8/@block~1link/file ${describe('@frames/.local/notes.frame.json')}`,
        `${items}/9/@block~1link/ref ${describe('@frames/ben.local/checks.workflows.json')}`,
        `${items}/10/@block~1table/row_trigger/link/file ${describe('@frames/.local/rows.json')}`,
      ],
    });
  });
});
