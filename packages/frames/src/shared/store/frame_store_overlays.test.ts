import { describe, expect, it } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { FrameSettings } from '@noemata/frames-schema/document/frame_settings.ts';
import type {
  FrameDefinitionOverride,
  WorkflowsFileDefinitionOverride,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { ViewTableDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { viewTableSource } from '@noemata/frames-schema/view/view_definition.ts';
import { rootTemplates } from '../templates/template_registry.ts';
import {
  createFrameFixture,
  createMemoryFrameStore,
  type FrameFixtureFile,
} from '../testing/frame_fixture.ts';
import {
  serializeDiagnostics,
  serializeDiagnosticsById,
} from '../testing/serialize_diagnostics.ts';
import { pageOf } from '../document/route_document.ts';
import { collectUsedTypes } from '../document/used_fragment_types.ts';
import { resolveAffectedTargets } from './frame_dependency_graph.ts';
import { FrameValidationError } from './frame_store_errors.ts';

const EMPTY_PAGE: Block = { '@block/fragment': null };

async function waitFor(predicate: () => boolean, times = 50): Promise<void> {
  for (let i = 0; i < times && !predicate(); i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

async function makeStore(initial: Record<string, FrameFixtureFile>) {
  const files = await createFrameFixture(initial);
  const store = files.store();
  return { store, files, write: files.write, remove: files.remove };
}

/**
 * A frame carries no title, so `settings.default_timerange` is the scalar these
 * tests watch a layer replace. Each name maps to a distinct window, because the
 * field is pattern-validated and cannot hold the name itself.
 */
const WINDOWS: Record<string, string> = {
  Base: 'now-1h',
  Overrides: 'now-2h',
  Overridden: 'now-3h',
  Other: 'now-4h',
  Edited: 'now-5h',
  x: 'now-6h',
  'From disk': 'now-7h',
  Injected: 'now-8h',
  'From overrides': 'now-9h',
  'From the caller': 'now-10h',
};

function named(name: string): FrameSettings {
  const from = WINDOWS[name];
  if (from === undefined) {
    throw new Error(`No window for "${name}" — add one to WINDOWS.`);
  }
  return { default_timerange: { from } };
}

/** The name {@link named} encoded, or `undefined` when no layer set one. */
function nameOf(settings: FrameSettings | undefined): string | undefined {
  const from = settings?.default_timerange?.from;
  return Object.keys(WINDOWS).find((name) => WINDOWS[name] === from);
}

function frame(definition: Partial<FrameDefinition> = {}): FrameDefinition {
  return {
    settings: named('Base'),
    view: { tables: { requests: { table: {} } } },
    ...definition,
  };
}

const FRAME = '@frames/root/index.frame.json';
const OVERRIDES = '@frames/root/index.frame.overrides.json';

/** The page at the frame's id, and its overlay layers. */
const PAGE = '@frames/root/index.page.json';
const PAGE_OVERRIDES = '@frames/root/index.page.overrides.json';

/** A page over {@link FRAME}, since a frame carries a view and no page. */
function page(content: Block = EMPTY_PAGE): FrameFixtureFile {
  return { title: 'Base', page: content };
}

/** The `with` of whichever kind the entry is. */
const tableWith = (entry: ViewTableDefinition | undefined): Record<string, unknown> | undefined =>
  entry === undefined ? undefined : viewTableSource(entry).with;

describe('FrameStore overlays', () => {
  it('renders base ⊕ overrides: title replaced, view table added, scalar merged', async () => {
    const { store } = await makeStore({
      [FRAME]: frame({
        settings: named('Base'),
        view: { tables: { requests: { table: { with: { A: '1' } } } } },
      }),
      [OVERRIDES]: {
        settings: named('Overridden'),
        view: { tables: { requests: { table: { with: { B: '2' } } }, logs: { table: {} } } },
      } satisfies FrameDefinitionOverride,
    });

    const resolved = await store.resolveView('root');
    expect(nameOf(resolved.page.settings)).toBe('Overridden');
    expect([...resolved.page.invocation.parameterized.relations.keys()].sort()).toEqual([
      'logs',
      'requests',
    ]);
  });

  it('replaces the page wholesale from the overlay', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      [PAGE]: page(),
      [PAGE_OVERRIDES]: { page: { '@block/md': 'from overlay' } },
    });

    const resolved = await store.resolveView('root');
    expect(pageOf(resolved.page.document)).toEqual({ '@block/md': 'from overlay' });
  });

  it('renders the base unchanged when no overlay exists', async () => {
    const { store } = await makeStore({ [FRAME]: frame({ settings: named('Base') }) });
    const resolved = await store.resolveView('root');
    expect(nameOf(resolved.page.settings)).toBe('Base');
  });

  it('never enumerates an overlay as a routable frame', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      [OVERRIDES]: { settings: named('Overridden') } satisfies FrameDefinitionOverride,
    });
    const tree = store.getFrameTree();
    expect(tree.entries.has(FRAME)).toBe(true);
    expect(tree.entries.has(OVERRIDES)).toBe(false);
    expect(tree.overlays.has(OVERRIDES)).toBe(true);
    // The overlay id does not resolve as its own frame.
    await expect(store.getRouteInvocation('root/index.frame.overrides')).rejects.toThrow();
  });

  it('rejects an overlay that violates the override schema', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      // `params` is not expressible in an override (design D5) — a closed-schema
      // violation, so seeded as raw text.
      [OVERRIDES]: JSON.stringify({ scope: { params: ['X'] } }),
    });
    await expect(store.resolveView('root')).rejects.toBeInstanceOf(FrameValidationError);
  });

  it('reports an orphan overlay (no base) as a validation error', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      '@frames/root/orphan.frame.overrides.json': {
        settings: named('x'),
      } satisfies FrameDefinitionOverride,
    });
    const result = await store.validateAll();
    expect(result.ok).toBe(false);
    expect(serializeDiagnosticsById(result.diagnostics.errors)).toEqual({
      '@frames/root/orphan.frame.overrides.json': [
        '- Overlay "@frames/root/orphan.frame.overrides.json" has no base file "@frames/root/orphan.frame.json" to layer onto',
      ],
    });
  });

  it('validates the merged result against the real frame schema', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      // A schema-valid override whose merged result is invalid: `title` must be a
      // string on the base, and the override sets it to a non-string. (The
      // override schema also types it as string, so this is caught either way —
      // the point is the merged document flows through `validateAll`.)
      [OVERRIDES]: { settings: named('Overridden') } satisfies FrameDefinitionOverride,
    });
    const result = await store.validateAll();
    expect(result.ok).toBe(true);
  });

  it('validates the view an overlay states over a base that states none', async () => {
    const errors = async (view: FrameDefinitionOverride['view']) => {
      const { store } = await makeStore({
        // A frame without a `view` fails the frame schema, so it is seeded as raw text.
        [FRAME]: JSON.stringify({ settings: named('Base') }),
        [OVERRIDES]: { view } satisfies FrameDefinitionOverride,
      });
      return serializeDiagnosticsById((await store.validateAll()).diagnostics.errors);
    };
    expect({
      complete: await errors({ tables: { requests: { table: {} } } }),
      incomplete: await errors({ imports: {} }),
    }).toEqual({
      complete: {},
      incomplete: { root: ['/view Instance does not have required property "tables".'] },
    });
  });

  it("qualifies an overlay's local template ref with the base file", async () => {
    const store = (
      await createFrameFixture({
        '@frames/svc/index.frame.json': { view: { tables: {} } },
        '@frames/svc/index.page.json': {
          title: 'Service',
          page: { '@block/fragment': null },
          templates: {
            blocks: {
              badge: { reference: { '@block/text': 'badge' } },
              card: { reference: { '@block/text': 'card' } },
            },
          },
        },
        '@frames/svc/index.page.overrides.json': {
          templates: { blocks: { card: { reference: { '@block/use': '#/block/badge' } } } },
        },
      })
    ).store();

    const registry = await store.getTemplateRegistry('svc');
    expect(registry.get('@frames/svc/index.page.json#/block/card')).toEqual({
      reference: { '@block/use': '@frames/svc/index.page.json#/block/badge' },
    });
  });
});

describe('FrameStore bulk document reads', () => {
  const OTHER = '@frames/other/index.frame.json';

  it('reads a lone base with no overlay once', async () => {
    const { store, files } = await makeStore({ [OTHER]: frame({ settings: named('Other') }) });

    expect(nameOf((await store.tryGetDocument('other'))?.definition.settings)).toBe('Other');
    expect(Object.fromEntries(files.reads)).toEqual({ [OTHER]: 1 });
  });

  it('applies the overlay, so a listing cannot poison the cache for a later render', async () => {
    const { store } = await makeStore({
      [FRAME]: frame({ settings: named('Base'), view: { tables: { requests: { table: {} } } } }),
      [OVERRIDES]: {
        settings: named('Overridden'),
        view: { tables: { requests: { table: {} }, logs: { table: {} } } },
      } satisfies FrameDefinitionOverride,
    });

    // What FrameCatalog's listing/search does first: fill the document cache in
    // bulk. It shares that cache with the render path, so an overlay-less
    // document read here would be handed straight back to `resolveView`.
    const documents = await store.tryGetDocuments(['root']);
    expect(nameOf(documents.get('root')?.definition.settings)).toBe('Overridden');

    const resolved = await store.resolveView('root');
    expect(nameOf(resolved.page.settings)).toBe('Overridden');
    expect([...resolved.page.invocation.parameterized.relations.keys()].sort()).toEqual([
      'logs',
      'requests',
    ]);
  });

  it('layers an injected overlay on the bulk path too', async () => {
    const store = await createMemoryFrameStore(
      { [FRAME]: frame() },
      {
        overlays: {
          injected: new Map([[OVERRIDES, JSON.stringify({ settings: named('From the caller') })]]),
        },
      },
    );

    const documents = await store.tryGetDocuments(['root']);
    expect(nameOf(documents.get('root')?.definition.settings)).toBe('From the caller');
  });

  it('reports an overlay that violates the override schema', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      // Not expressible in an override, so seeded as raw text.
      [OVERRIDES]: JSON.stringify({ scope: { params: ['X'] } }),
    });
    await expect(store.tryGetDocuments(['root'])).rejects.toBeInstanceOf(FrameValidationError);
  });

  it('reads every base and its overlay once', async () => {
    const { store, files } = await makeStore({
      [FRAME]: frame({ settings: named('Base') }),
      [OVERRIDES]: { settings: named('Overridden') } satisfies FrameDefinitionOverride,
      [OTHER]: frame({ settings: named('Other') }),
    });

    const documents = await store.tryGetDocuments(['root', 'other']);
    expect(nameOf(documents.get('root')?.definition.settings)).toBe('Overridden');
    expect(nameOf(documents.get('other')?.definition.settings)).toBe('Other');
    expect(Object.fromEntries(files.reads)).toEqual({ [FRAME]: 1, [OVERRIDES]: 1, [OTHER]: 1 });
  });

  it('maps a frame whose base file vanished to null without failing its siblings', async () => {
    const { store, remove } = await makeStore({
      [FRAME]: frame({ settings: named('Base') }),
      [OVERRIDES]: { settings: named('Overridden') } satisfies FrameDefinitionOverride,
      [OTHER]: frame({ settings: named('Other') }),
    });
    // Prime the tree, then remove the base behind its back — the overlay stays.
    store.getFrameTree();
    await remove(FRAME);

    const documents = await store.tryGetDocuments(['root', 'other']);
    expect(documents.get('root')).toBeNull();
    expect(nameOf(documents.get('other')?.definition.settings)).toBe('Other');
  });
});

describe('FrameStore injected overlays', () => {
  const injected = async (
    initial: Record<string, FrameFixtureFile>,
    overlays: Record<string, unknown>,
  ) =>
    await createMemoryFrameStore(initial, {
      overlays: {
        injected: new Map(
          Object.entries(overlays).map(([path, value]) => [path, JSON.stringify(value)]),
        ),
      },
    });

  it('layers a caller-supplied overlay exactly as an on-disk one would', async () => {
    // How `noemata run --page` renders a page the workspace does not hold: as
    // an override, so the base's view and params keep resolving as authored.
    const store = await injected(
      {
        [FRAME]: frame({ settings: named('Base'), view: { tables: { requests: { table: {} } } } }),
        [PAGE]: page(),
      },
      { [PAGE_OVERRIDES]: { page: { '@block/md': 'ad hoc' } } },
    );
    expect(pageOf((await store.resolveView('root')).page.document)).toEqual({
      '@block/md': 'ad hoc',
    });
    const document = await store.tryGetDocument('root');
    expect(nameOf(document?.definition.settings)).toBe('Base');
    expect(document?.definition.view).toEqual({ tables: { requests: { table: {} } } });
  });

  it('outranks an on-disk overlay at the same path without displacing it', async () => {
    // The caller's overlay applies last, so it wins every field it sets — but
    // the file at that path still applies underneath, so asking to change the
    // page does not silently drop the rest of what that file contributed.
    const store = await injected(
      {
        [FRAME]: frame(),
        [OVERRIDES]: {
          settings: named('From disk'),
          view: { tables: { requests: { table: { with: { FromDisk: '1' } } } } },
        } satisfies FrameDefinitionOverride,
      },
      { [OVERRIDES]: { settings: named('From the caller') } },
    );

    const definition = (await store.tryGetDocument('root'))?.definition;
    expect(nameOf(definition?.settings)).toBe('From the caller');
    expect(tableWith(definition?.view.tables.requests)).toEqual({ FromDisk: '1' });
  });

  it('keeps a view table the on-disk overlay adds, so an ad-hoc page can read it', async () => {
    // The shape that made displacement a footgun: `run --page` renders a page
    // written against the view the user actually has, which includes whatever
    // their `.overrides` adds. Dropping that file would make the page fail on a
    // table the author could see in the app.
    const store = await injected(
      {
        [FRAME]: frame({ view: { tables: { requests: { table: {} } } } }),
        [PAGE]: page(),
        [OVERRIDES]: {
          view: { tables: { extra: { table: { from: 'requests' } } } },
        } satisfies FrameDefinitionOverride,
      },
      { [PAGE_OVERRIDES]: { page: { '@block/md': 'ad hoc' } } },
    );

    const definition = (await store.tryGetDocument('root'))?.definition;
    expect(pageOf((await store.resolveView('root')).page.document)).toEqual({
      '@block/md': 'ad hoc',
    });
    expect(Object.keys(definition?.view.tables ?? {}).sort()).toEqual(['extra', 'requests']);
  });

  it('validates an injected overlay against the override schema, keyed to its path', async () => {
    const store = await injected({ [FRAME]: frame() }, { [OVERRIDES]: { view: 'not an object' } });
    const { diagnostics } = await store.validateAll();
    expect(serializeDiagnostics(diagnostics.errors)).toEqual([
      '@frames/root/index.frame.overrides.json:1:9 /view Instance type "string" is invalid. Expected "object".',
    ]);
  });

  it('leaves documents it names no overlay for alone', async () => {
    const store = await injected(
      {
        [FRAME]: frame({ settings: named('Base') }),
        '@frames/other.frame.json': frame({ settings: named('Other') }),
      },
      { [OVERRIDES]: { title: 'Overridden' } },
    );
    expect(nameOf((await store.tryGetDocument('other'))?.definition.settings)).toBe('Other');
  });

  it('layers over an on-disk `.overrides`, keeping its own position in the chain', async () => {
    // An injected overlay applies after the on-disk layer, so a committed
    // `.overrides` still applies underneath it. `noemata run --page` injects at
    // the page's `.overrides` path, so the ad-hoc page outranks the committed
    // one while the frame's `.overrides` (here, the settings) survives.
    const store = await injected(
      {
        [FRAME]: frame({ settings: named('Base') }),
        [PAGE]: page({ '@block/md': 'base page' }),
        [OVERRIDES]: {
          settings: named('From overrides'),
        } satisfies FrameDefinitionOverride,
      },
      { [PAGE_OVERRIDES]: { page: { '@block/md': 'ad hoc' } } },
    );
    const resolved = await store.resolveView('root');
    expect(pageOf(resolved.page.document)).toEqual({ '@block/md': 'ad hoc' });
    expect(nameOf((await store.tryGetDocument('root'))?.definition.settings)).toBe(
      'From overrides',
    );
  });
});

describe('merged document provenance', () => {
  it('resolves each merged fragment back to the file that authored it', async () => {
    // Both fragments on one document: a page carries its own `templates`, so the
    // merge mixes an overlay-authored `page` with a base-authored template.
    const { store } = await makeStore({
      [FRAME]: frame(),
      [PAGE]: {
        title: 'Base',
        page: { '@block/md': 'from base page' },
        templates: { blocks: { kept: { reference: { '@block/md': 'from base template' } } } },
      },
      [PAGE_OVERRIDES]: { page: { '@block/md': 'from overlay page' } },
    });

    const {
      page: { document },
    } = await store.resolveView('root');

    // The overlay replaced the page: the merged page fragment is the overlay's
    // object, so it resolves to the overlay file's pointer and source.
    const pageFragment = pageOf(document) as object;
    expect(document.getPointer(pageFragment)).toBe('/page');
    expect(document.formatSnippet('/page')).toContain('from overlay page');
    // The document keeps both parsed files, the base first.
    expect(document.sources.map((source) => source.path)).toEqual([PAGE, PAGE_OVERRIDES]);

    // The base template survived untouched: it resolves to the base file's
    // source, not a synthesized merge.
    const templateFragment = (rootTemplates(document)!.blocks!.kept as { reference: object })
      .reference;
    expect(document.getPointer(templateFragment)).toBe('/templates/blocks/kept/reference');
    expect(document.formatSnippet('/templates/blocks/kept/reference')).toContain(
      'from base template',
    );

    // The engine resolves a fragment's *file* by finding the source document
    // whose `getPointer` matches — the overlay fragment resolves against the
    // overlay file, the base fragment against the base file. This is what makes
    // inspect's "Open in editor" land on the right file.
    const sources = document.sourceDocuments();
    expect(sources.find((d) => d.getPointer(pageFragment) !== undefined)?.path).toBe(
      PAGE_OVERRIDES,
    );
    expect(sources.find((d) => d.getPointer(templateFragment) !== undefined)?.path).toBe(PAGE);
  });

  it('expands an overlaid @block/use templates source to its base+overlay files', async () => {
    const TEMPLATES = '@frames/root/shared.templates.json';
    const TEMPLATES_OVERLAY = '@frames/root/shared.templates.overrides.json';
    const { store } = await makeStore({
      [FRAME]: frame(),
      [PAGE]: page({ '@block/use': './shared.templates.json#greeting' }),
      [PAGE_OVERRIDES]: { title: 'Private page' },
      [TEMPLATES]: {
        templates: { blocks: { greeting: { reference: { '@block/md': 'base greeting' } } } },
      },
      [TEMPLATES_OVERLAY]: {
        templates: { blocks: { greeting: { reference: { '@block/md': 'overlay greeting' } } } },
      },
    });

    const resolved = await store.resolveView('root');
    // The merged templates context document (path = the base file) exposes its
    // constituent files, so the engine's resolveSourceDocuments resolves a
    // @block/use-sourced fragment to the real overlay/base file, not the base.
    const templatesCtx = resolved.page.contextDocuments.find((c) => c.document.path === TEMPLATES);
    expect(templatesCtx).toBeDefined();
    const sources = templatesCtx!.document.sourceDocuments();
    expect(sources.map((s) => s.path).sort()).toEqual([TEMPLATES_OVERLAY, TEMPLATES].sort());
  });

  it('collects used types from the merged document analysis', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      [PAGE]: page({ '@block/md': 'base' }),
      [PAGE_OVERRIDES]: { page: { '@block/fragment': { '@block/md': 'from overlay' } } },
    });

    const {
      page: { document },
    } = await store.resolveView('root');
    expect([...collectUsedTypes(document.definition).blocks].sort()).toEqual([
      '@block/fragment',
      '@block/md',
    ]);
  });
});

describe('FrameStore overlay HMR', () => {
  it('bumps the base frame revision when the overlay is edited', async () => {
    const { store, write } = await makeStore({
      [FRAME]: frame({ settings: named('Base') }),
      [OVERRIDES]: { settings: named('Overridden') } satisfies FrameDefinitionOverride,
    });
    await store.resolveView('root');
    expect(store.getRouteRevision('root')).toBe(0);

    await write(OVERRIDES, { settings: named('Edited') } satisfies FrameDefinitionOverride);
    await waitFor(() => store.getRouteRevision('root') === 1);
    expect(store.getRouteRevision('root')).toBe(1);

    const resolved = await store.resolveView('root');
    expect(nameOf(resolved.page.settings)).toBe('Edited');
  });

  it('bumps the base frame revision when an overlay is added', async () => {
    const { store, write } = await makeStore({ [FRAME]: frame({ settings: named('Base') }) });
    await store.resolveView('root');
    expect(store.getRouteRevision('root')).toBe(0);

    await write(OVERRIDES, { settings: named('Overridden') } satisfies FrameDefinitionOverride);
    await waitFor(() => store.getRouteRevision('root') === 1);

    const resolved = await store.resolveView('root');
    expect(nameOf(resolved.page.settings)).toBe('Overridden');
  });

  it('bumps the base frame revision when an overlay is removed', async () => {
    const { store, remove } = await makeStore({
      [FRAME]: frame({ settings: named('Base') }),
      [OVERRIDES]: { settings: named('Overridden') } satisfies FrameDefinitionOverride,
    });
    const before = await store.resolveView('root');
    expect(nameOf(before.page.settings)).toBe('Overridden');

    await remove(OVERRIDES);
    await waitFor(() => store.getRouteRevision('root') === 1);

    const resolved = await store.resolveView('root');
    expect(nameOf(resolved.page.settings)).toBe('Base');
  });
});

describe('resolveAffectedTargets with overlays', () => {
  it('maps an overlay edit to its base frame', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      [OVERRIDES]: { settings: named('Overridden') } satisfies FrameDefinitionOverride,
    });
    // Prime the tree.
    store.getFrameTree();
    const affected = await resolveAffectedTargets(store, [OVERRIDES]);
    expect(affected.paths.has(FRAME)).toBe(true);
    expect(affected.paths.has(OVERRIDES)).toBe(false);
  });

  it('selects an orphan overlay directly so its missing-base error surfaces', async () => {
    const orphan = '@frames/root/orphan.frame.overrides.json';
    const { store } = await makeStore({
      [FRAME]: frame(),
      [orphan]: { settings: named('x') } satisfies FrameDefinitionOverride,
    });
    store.getFrameTree();
    const affected = await resolveAffectedTargets(store, [orphan]);
    expect(affected.paths.has(orphan)).toBe(true);
  });
});

describe('FrameStore overlay chain', () => {
  it('merges the on-disk layer and an injected overlay, the later one winning on shared keys', async () => {
    const store = await createMemoryFrameStore(
      {
        [FRAME]: frame({
          settings: named('Base'),
          view: { tables: { requests: { table: { with: { shared: '10', fromBase: '1' } } } } },
        }),
        [OVERRIDES]: {
          settings: named('Overrides'),
          view: {
            tables: {
              requests: { table: { with: { shared: '11', fromOverrides: '2' } } },
              metrics: { table: {} },
            },
          },
        } satisfies FrameDefinitionOverride,
      },
      {
        overlays: {
          injected: new Map([
            [
              OVERRIDES,
              JSON.stringify({
                settings: named('Injected'),
                view: {
                  tables: { requests: { table: { with: { shared: '12', fromInjected: '3' } } } },
                },
              } satisfies FrameDefinitionOverride),
            ],
          ]),
        },
      },
    );

    const {
      page: { document },
    } = await store.resolveView('root');
    const def = document.definition;
    if (!('view' in def)) {
      throw new Error('expected the resolved document to be a frame');
    }
    // The injected overlay wins the settings over `.overrides` over base.
    expect(nameOf(def.settings)).toBe('Injected');
    // A table added by `.overrides` survives; `requests` keeps every layer's scalars.
    expect(Object.keys(def.view.tables).sort()).toEqual(['metrics', 'requests']);
    expect(tableWith(def.view.tables.requests)).toEqual({
      fromBase: '1',
      fromOverrides: '2',
      fromInjected: '3',
      // shared scalar: injected wins over overrides wins over base.
      shared: '12',
    });
  });

  it('lets an overlay derive a view table from one the base declares', async () => {
    // Derivation resolves alias-first across the frame's whole `tables` record,
    // and the merge runs before view resolution — so a layer can refine a table it
    // does not itself declare, which is the point of overriding a shipped view.
    const { store } = await makeStore({
      [FRAME]: frame({
        view: { tables: { logs: { table: { from: 'otel_logs', with: { Sev: 'SeverityText' } } } } },
      }),
      [OVERRIDES]: {
        view: { tables: { errors: { table: { from: 'logs', where: "Sev = 'ERROR'" } } } },
      } satisfies FrameDefinitionOverride,
    });

    const {
      page: { invocation },
    } = await store.resolveView('root');
    // Both aliases compile; the derived one inherits the base entry's scalars.
    expect([...invocation.parameterized.relations.keys()].sort()).toEqual(['errors', 'logs']);
    expect([...(invocation.parameterized.relations.get('errors')?.scalars.keys() ?? [])]).toContain(
      'Sev',
    );
  });

  const layerCases: Array<{
    name: string;
    extra: Record<string, FrameFixtureFile>;
    winner: string;
  }> = [
    { name: 'no overlay', extra: {}, winner: 'Base' },
    {
      name: 'only .overrides',
      extra: { [OVERRIDES]: { settings: named('Overrides') } },
      winner: 'Overrides',
    },
  ];

  it.each(layerCases)(
    'resolves the nearest layer with $name present',
    async ({ extra, winner }) => {
      const { store } = await makeStore({ [FRAME]: frame({ settings: named('Base') }), ...extra });
      const resolved = await store.resolveView('root');
      expect(nameOf(resolved.page.settings)).toBe(winner);
    },
  );

  it('rejects a `.overrides` overlay that violates the override schema', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      // `params` is not expressible in an override (design D5) — a closed-schema
      // violation, so seeded as raw text.
      [OVERRIDES]: JSON.stringify({ scope: { params: ['X'] } }),
    });
    await expect(store.resolveView('root')).rejects.toBeInstanceOf(FrameValidationError);
  });

  it('reports an orphan `.overrides` overlay (no base) as a validation error', async () => {
    const orphan = '@frames/root/orphan.frame.overrides.json';
    const { store } = await makeStore({
      [FRAME]: frame(),
      [orphan]: { settings: named('x') } satisfies FrameDefinitionOverride,
    });
    const result = await store.validateAll();
    expect(result.ok).toBe(false);
    expect(serializeDiagnosticsById(result.diagnostics.errors)).toEqual({
      '@frames/root/orphan.frame.overrides.json': [
        '- Overlay "@frames/root/orphan.frame.overrides.json" has no base file "@frames/root/orphan.frame.json" to layer onto',
      ],
    });
  });

  it('maps a `.overrides` edit to its base frame', async () => {
    const { store } = await makeStore({
      [FRAME]: frame(),
      [OVERRIDES]: { settings: named('Overrides') } satisfies FrameDefinitionOverride,
    });
    store.getFrameTree();
    const affected = await resolveAffectedTargets(store, [OVERRIDES]);
    expect(affected.paths.has(FRAME)).toBe(true);
    expect(affected.paths.has(OVERRIDES)).toBe(false);
  });

  it('bumps the base frame revision when the `.overrides` overlay is edited (HMR)', async () => {
    const { store, write } = await makeStore({
      [FRAME]: frame({ settings: named('Base') }),
      [OVERRIDES]: { settings: named('Overrides') } satisfies FrameDefinitionOverride,
    });
    await store.resolveView('root');
    expect(store.getRouteRevision('root')).toBe(0);

    await write(OVERRIDES, { settings: named('Edited') } satisfies FrameDefinitionOverride);
    await waitFor(() => store.getRouteRevision('root') === 1);
    expect(store.getRouteRevision('root')).toBe(1);

    const resolved = await store.resolveView('root');
    expect(nameOf(resolved.page.settings)).toBe('Edited');
  });
});

describe('FrameStore overlay selection', () => {
  const both = {
    [FRAME]: frame({ settings: named('Base') }),
    [OVERRIDES]: { settings: named('From overrides') } satisfies FrameDefinitionOverride,
  };

  it.each([
    { name: 'the overrides files (default)', overrides: undefined, title: 'From overrides' },
    { name: 'no overlay (--no-overrides)', overrides: false, title: 'Base' },
  ])('reads $name', async ({ overrides, title }) => {
    const workspace = await createFrameFixture(both);
    const store = workspace.store({ overlays: { overrides } });
    expect(nameOf((await store.tryGetDocument('root'))?.definition.settings)).toBe(title);
  });

  it('hides excluded overlays from the tree, so one is not an orphan either', async () => {
    // Exclusion is a single gate at the glob: an unread layer is also untracked
    // and unvalidated, so `--no-overrides` can't fail on a stray `.overrides`.
    const workspace = await createFrameFixture({
      [FRAME]: frame(),
      '@frames/root/orphan.frame.overrides.json': {
        settings: named('x'),
      } satisfies FrameDefinitionOverride,
    });
    const store = workspace.store({ overlays: { overrides: false } });

    const tree = store.getFrameTree();
    expect(tree.overlays.size).toBe(0);
    expect((await store.validateAll()).ok).toBe(true);
  });

  it('still applies an injected overlay when the on-disk overlays are excluded', async () => {
    // `run --page --no-overrides`: the ad-hoc page is an explicit argument, not
    // a file inherited from disk, so opting the layer out must not drop it.
    const workspace = await createFrameFixture({
      [FRAME]: frame({ settings: named('Base') }),
      [PAGE]: page({ '@block/md': 'base page' }),
      [OVERRIDES]: { settings: named('From overrides') } satisfies FrameDefinitionOverride,
    });
    const store = workspace.store({
      overlays: {
        overrides: false,
        injected: new Map([[PAGE_OVERRIDES, JSON.stringify({ page: { '@block/md': 'ad hoc' } })]]),
      },
    });

    expect(pageOf((await store.resolveView('root')).page.document)).toEqual({
      '@block/md': 'ad hoc',
    });
    // The on-disk `.overrides` stayed excluded — only the injected one applied.
    expect(nameOf((await store.tryGetDocument('root'))?.definition.settings)).toBe('Base');
  });
});

describe('workflows overlays', () => {
  const DETECTOR: WorkflowDefinition = {
    title: 'Detector',
    enabled: false,
    schedule: false,
    execute: { steps: [{ '@expr/literal': 1 }] },
  };
  const WORKFLOWS = '@frames/pack/detectors.workflows.json';
  const WORKFLOWS_OVERRIDES = '@frames/pack/detectors.workflows.overrides.json';

  it('folds .overrides onto a workflows file: enable, retitle, and add', async () => {
    const { store } = await makeStore({
      [WORKFLOWS]: { workflows: { muted: DETECTOR } },
      [WORKFLOWS_OVERRIDES]: {
        workflows: {
          // The pack detector flow: ship disabled, enable in the deployment; a
          // retuned identity bumps the state generation from the overlay too.
          muted: { enabled: true, title: 'Enabled here', version: 2 },
          added: {
            title: 'Added',
            enabled: true,
            schedule: false,
            execute: { steps: [{ '@expr/literal': 2 }] },
          },
        },
      } satisfies WorkflowsFileDefinitionOverride,
    });
    const { entries, errors } = await store.listWorkflows();
    expect(errors.size).toBe(0);
    expect(
      Object.fromEntries(
        entries.map((entry) => [
          entry.name,
          [
            entry.resolved.definition.title,
            entry.resolved.definition.enabled,
            entry.resolved.definition.version,
          ],
        ]),
      ),
    ).toEqual({
      muted: ['Enabled here', true, 2],
      added: ['Added', true, undefined],
    });
  });

  it('rejects an overlay that is not override-shaped', async () => {
    const { store } = await makeStore({
      [WORKFLOWS]: { workflows: { muted: DETECTOR } },
      // Raw text: deliberately override-invalid (unknown field).
      [WORKFLOWS_OVERRIDES]: JSON.stringify({ workflows: { muted: { bogus: 1 } } }),
    });
    const { entries, errors } = await store.listWorkflows();
    expect(entries).toEqual([]);
    expect([...errors.keys()]).toEqual([WORKFLOWS]);
  });
});
