import { describe, it, expect } from 'vitest';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import type { FrameStore } from './frame_store.ts';
import { resolveAffectedTargets } from './frame_dependency_graph.ts';

/** Build a read-only in-memory workspace from a `path → JSON value | raw string` map. */
function makeStore(filesByPath: Record<string, unknown>): Promise<FrameStore> {
  return createMemoryFrameStore(
    Object.fromEntries(
      Object.entries(filesByPath).map(([path, value]) => [
        path,
        typeof value === 'string' ? value : JSON.stringify(value),
      ]),
    ),
  );
}

const PAGE = { '@block/fragment': null };
const TABLE_VIEW = { tables: { requests: { table: {} } } };
const GUIDED_WORKFLOW = {
  title: 'Check',
  enabled: true,
  schedule: false,
  execute: { steps: [{ '@expr/literal': 1 }] },
};

/**
 * A small tree exercising every dependency edge:
 * - `shared/base` — a shared view frame.
 * - `services` (parent) → `services/{ServiceName}` (child) whose view refs `shared/base`.
 * - `buttons.templates.json` used by `dash` via `@block/use`.
 * - `services/logs.page.json` — a flat page hosted by `services` with no `ServiceName` value.
 */
function makeTreeStore(): Promise<FrameStore> {
  return makeStore({
    '@frames/shared/base.frame.json': { title: 'base', view: TABLE_VIEW, page: PAGE },
    '@frames/services/index.frame.json': { title: 'services', view: TABLE_VIEW, page: PAGE },
    '@frames/services/{ServiceName}/index.frame.json': {
      title: 'service',
      view: { imports: { 'shared/base': {} }, tables: {} },
      page: PAGE,
    },
    '@frames/shared/buttons.templates.json': {
      templates: { primary: { '@block/fragment': null } },
    },
    '@frames/dash.frame.json': {
      title: 'dash',
      view: TABLE_VIEW,
      page: { '@block/use': '@frames/shared/buttons.templates.json#primary' },
    },
    '@frames/services/logs.page.json': { title: 'logs', page: PAGE },
  });
}

/** Sorted affected paths — a stable, self-documenting shape for `.toEqual()`. */
async function affected(store: FrameStore, changed: string[]): Promise<string[]> {
  const { paths } = await resolveAffectedTargets(store, changed);
  return [...paths].sort();
}

describe('getRouteDependencies', () => {
  it('includes route, view, template, and candidate page dependencies', async () => {
    const store = await makeTreeStore();
    const deps = await store.getRouteDependencies('services/{ServiceName}');
    expect([...deps].sort()).toEqual([
      '?hosted-resources:services/{ServiceName}',
      '?hosted-resources:shared/base',
      '@frames/services/index.frame.json',
      '@frames/services/{ServiceName}.page.json',
      '@frames/services/{ServiceName}/index.frame.json',
      '@frames/services/{ServiceName}/index.page.json',
      '@frames/shared/base.frame.json',
    ]);
  });

  it('includes a `@block/use` templates file in the closure', async () => {
    const store = await makeTreeStore();
    const deps = await store.getRouteDependencies('dash');
    expect([...deps].sort()).toEqual([
      '?hosted-resources:dash',
      '@frames/dash.frame.json',
      '@frames/dash.page.json',
      '@frames/dash/index.page.json',
      '@frames/shared/buttons.templates.json',
    ]);
  });

  it('includes concrete override files for a frame', async () => {
    const store = await makeTreeStore();
    const deps = await store.getRouteDependencies('services/checkout');
    expect([...deps].filter((dep) => dep.startsWith('@frames/services/checkout')).sort()).toEqual([
      '@frames/services/checkout.frame.json',
      '@frames/services/checkout.page.json',
      '@frames/services/checkout/index.frame.json',
      '@frames/services/checkout/index.page.json',
    ]);
  });

  it('includes the frame for a concrete {Name} folder', async () => {
    const store = await makeStore({
      '@frames/services/{ServiceName}/index.frame.json': { title: 'service', view: TABLE_VIEW },
      '@frames/services/redis/latency.page.json': { title: 'latency', page: PAGE },
    });
    const deps = await store.getRouteDependencies('services/redis/latency');
    expect([...deps].filter((dep) => dep.startsWith('@frames/services/redis')).sort()).toEqual([
      '@frames/services/redis.frame.json',
      '@frames/services/redis.page.json',
      '@frames/services/redis/index.frame.json',
      '@frames/services/redis/index.page.json',
      '@frames/services/redis/latency.page.json',
    ]);
  });
});

describe('resolveAffectedTargets', () => {
  it('selects changed manifests and changed or deleted files in a published pack', async () => {
    const store = await makeStore({
      '@frames/acme/.pack.json': {
        integrationId: 'acme',
        version: '1.0.0',
        files: [{ path: 'README.md', sha256: 'a'.repeat(64) }],
      },
      '@frames/acme/README.md': '# Acme',
      '@frames/acme/index.frame.json': { title: 'acme', view: TABLE_VIEW, page: PAGE },
    });
    expect(
      await affected(store, [
        '@frames/acme/.pack.json',
        '@frames/acme/README.md',
        '@frames/acme/gone.workflows.json',
        '@frames/other/README.md',
      ]),
    ).toEqual([
      '@frames/acme/.pack.json',
      '@frames/acme/README.md',
      '@frames/acme/gone.workflows.json',
    ]);
  });

  it('selects every frame that transitively references an edited shared view', async () => {
    const store = await makeTreeStore();
    expect(await affected(store, ['@frames/shared/base.frame.json'])).toEqual([
      '@frames/services/{ServiceName}/index.frame.json',
      '@frames/shared/base.frame.json',
    ]);
  });

  it('records the changed paths that select each target', async () => {
    const store = await makeTreeStore();
    const { causes } = await resolveAffectedTargets(store, [
      '@frames/shared/base.frame.json',
      '@frames/shared/buttons.templates.json',
    ]);
    expect(
      Object.fromEntries([...causes].sort().map(([path, from]) => [path, [...from].sort()])),
    ).toEqual({
      '@frames/dash.frame.json': ['@frames/shared/buttons.templates.json'],
      '@frames/services/{ServiceName}/index.frame.json': ['@frames/shared/base.frame.json'],
      '@frames/shared/base.frame.json': ['@frames/shared/base.frame.json'],
      '@frames/shared/buttons.templates.json': ['@frames/shared/buttons.templates.json'],
    });
  });

  it('selects the workflows files that read a changed template, and no others for a secret they do not read', async () => {
    const store = await makeStore({
      '@frames/services/index.frame.json': { title: 'services', view: TABLE_VIEW, page: PAGE },
      '@frames/services/checks.workflows.json': {
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: false,
            use: '@frames/library.templates.json#check',
          },
        },
      },
      '@frames/services/other.workflows.json': { workflows: {} },
      '@frames/library.templates.json': {
        templates: {
          workflows: { check: { reference: { execute: { steps: [{ '@expr/literal': 1 }] } } } },
        },
      },
      '@frames/token.secret.json': { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
    });
    expect({
      template: await affected(store, ['@frames/library.templates.json']),
      secret: await affected(store, ['@frames/token.secret.json']),
    }).toEqual({
      template: ['@frames/library.templates.json', '@frames/services/checks.workflows.json'],
      secret: ['@frames/token.secret.json'],
    });
  });

  it('selects the workflows files whose guides load a changed template file', async () => {
    const cell = (ref: string) =>
      ['```block', JSON.stringify({ '@block/use_lazy': ref }), '```'].join('\n');
    const store = await makeStore({
      '@frames/services/index.frame.json': { title: 'services', view: TABLE_VIEW, page: PAGE },
      '@frames/services/use.workflows.json': {
        workflows: {
          check: {
            ...GUIDED_WORKFLOW,
            guide: { use: { ref: './guides.templates.json#/block/guide' } },
          },
        },
      },
      '@frames/services/cell.workflows.json': {
        workflows: {
          check: { ...GUIDED_WORKFLOW, guide: cell('./cells.templates.json#/block/cell') },
        },
      },
      '@frames/services/guides.templates.json': {
        templates: {
          blocks: {
            guide: { reference: { '@block/use_lazy': './cells.templates.json#/block/cell' } },
          },
        },
      },
      '@frames/services/cells.templates.json': {
        templates: {
          blocks: { cell: { reference: { '@block/use': './shared.templates.json#/block/label' } } },
        },
      },
      '@frames/services/shared.templates.json': {
        templates: { blocks: { label: { reference: { '@block/md': 'label' } } } },
      },
    });
    expect({
      guide: await affected(store, ['@frames/services/guides.templates.json']),
      shared: await affected(store, ['@frames/services/shared.templates.json']),
    }).toEqual({
      guide: ['@frames/services/guides.templates.json', '@frames/services/use.workflows.json'],
      shared: [
        '@frames/services/cell.workflows.json',
        '@frames/services/shared.templates.json',
        '@frames/services/use.workflows.json',
      ],
    });
  });

  it('selects a workflows file whose guide loads a template lazily from an eagerly used template', async () => {
    const cell = [
      '```block',
      JSON.stringify({ '@block/use': './a.templates.json#/block/a' }),
      '```',
    ];
    const store = await makeStore({
      '@frames/services/index.frame.json': { title: 'services', view: TABLE_VIEW, page: PAGE },
      '@frames/services/check.workflows.json': {
        workflows: { check: { ...GUIDED_WORKFLOW, guide: cell.join('\n') } },
      },
      '@frames/services/a.templates.json': {
        templates: {
          blocks: { a: { reference: { '@block/use_lazy': './b.templates.json#/block/b' } } },
        },
      },
      '@frames/services/b.templates.json': {
        templates: { blocks: { b: { reference: { '@block/md': 'b' } } } },
      },
    });
    expect(await affected(store, ['@frames/services/b.templates.json'])).toEqual([
      '@frames/services/b.templates.json',
      '@frames/services/check.workflows.json',
    ]);
  });

  it('selects the users of an edited templates file, plus the file itself', async () => {
    const store = await makeTreeStore();
    expect(await affected(store, ['@frames/shared/buttons.templates.json'])).toEqual([
      '@frames/dash.frame.json',
      '@frames/shared/buttons.templates.json',
    ]);
  });

  it('selects users of missing templates through surviving template references', async () => {
    const store = await makeStore({
      '@frames/dash.frame.json': {
        view: TABLE_VIEW,
        page: { '@block/use': '@frames/buttons.templates.json#primary' },
      },
      '@frames/buttons.templates.json': {
        templates: { primary: { '@block/use': '@frames/deleted.templates.json#button' } },
      },
    });
    expect(await affected(store, ['@frames/deleted.templates.json'])).toEqual([
      '@frames/dash.frame.json',
    ]);
  });

  it('selects surviving dependents of deleted view imports', async () => {
    const store = await makeStore({
      '@frames/dash.frame.json': { view: { imports: { shared: {} }, tables: {} }, page: PAGE },
      '@frames/shared.frame.json': { view: { imports: { deleted: {} }, tables: {} } },
    });
    expect(await affected(store, ['@frames/deleted.frame.json'])).toEqual([
      '@frames/dash.frame.json',
      '@frames/shared.frame.json',
    ]);
  });

  it('selects a route-chain parent and its descendants (frames and pages)', async () => {
    const store = await makeTreeStore();
    expect(await affected(store, ['@frames/services/index.frame.json'])).toEqual([
      '@frames/services/index.frame.json',
      '@frames/services/logs.page.json',
      '@frames/services/{ServiceName}/index.frame.json',
    ]);
  });

  // The flat file `services/logs.page.json` belongs to `services` and binds no `ServiceName`.
  it('does not select a flat page when its neighboring parameterized frame changes', async () => {
    const store = await makeTreeStore();
    expect(await affected(store, ['@frames/services/{ServiceName}/index.frame.json'])).toEqual([
      '@frames/services/{ServiceName}/index.frame.json',
    ]);
  });

  it('selects a workflow whose host route reads the scope of an edited concrete ancestor', async () => {
    const store = await makeStore({
      '@frames/services/{ServiceName}/index.frame.json': { title: 'service', view: TABLE_VIEW },
      '@frames/services/redis/index.frame.json': {
        title: 'redis',
        scope: { where: "Tier = 'cache'" },
        view: TABLE_VIEW,
      },
      '@frames/services/{ServiceName}/{Operation}/index.frame.json': {
        title: 'operation',
        view: TABLE_VIEW,
      },
      '@frames/services/redis/get/check.workflows.json': { workflows: {} },
    });
    expect(await affected(store, ['@frames/services/redis/index.frame.json'])).toContain(
      '@frames/services/redis/get/check.workflows.json',
    );
  });

  it('ignores non-frame edits', async () => {
    const store = await makeTreeStore();
    // A `.ts` and a `.md` are inert for frame validation — neither is a frame
    // dependency file, so nothing is selected.
    const { paths } = await resolveAffectedTargets(store, [
      'apps/foo/src/bar.ts',
      '@frames/services/notes.md',
    ]);
    expect([...paths]).toEqual([]);
  });

  it('selects a page hosted by an edited frame', async () => {
    const store = await makeTreeStore();
    // The `services` frame hosts `services/logs.page.json`.
    expect(await affected(store, ['@frames/services/index.frame.json'])).toContain(
      '@frames/services/logs.page.json',
    );
  });
});
