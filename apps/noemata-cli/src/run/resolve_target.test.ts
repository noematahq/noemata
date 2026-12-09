import { describe, expect, it } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import {
  createMemoryFrameStore,
  type FrameFixtureFile,
} from '@noemata/frames/shared/testing/frame_fixture.ts';
import { resolveRunTarget } from '@noemata/frames/shared/runner/resolve_run_target.ts';
import { toWorkspacePaths } from './resolve_target.ts';

const PROJECT_DIR = '/projects/demo';

const FRAME: FrameDefinition = { view: { tables: {} } };

/**
 * A read-only store over a fixed set of workspace paths. A path alone seeds a
 * data-only frame (only the route shape matters here); a `[path, file]` pair
 * seeds that file, for the cases that need a declared param or raw markdown.
 */
async function storeWith(paths: Array<string | [string, FrameFixtureFile]>): Promise<FrameStore> {
  const files = Object.fromEntries(
    paths.map((entry) => (typeof entry === 'string' ? [entry, FRAME] : entry)),
  );
  return await createMemoryFrameStore(files);
}

const BLOCK: Block = { '@block/fragment': [] };

/** A page declaring one `routes.children` section per key. */
function pageWithSections(keys: string[]): PageDefinition {
  return {
    title: 'Hub',
    routes: {
      default: keys[0]!,
      children: Object.fromEntries(keys.map((key) => [key, { title: key, block: BLOCK }])),
    },
    page: BLOCK,
  };
}

const resolve = async (
  target: string,
  paths: Array<string | [string, FrameFixtureFile]>,
  cwd = PROJECT_DIR,
  overrideSections: string[] = [],
) =>
  resolveRunTarget({
    target,
    store: await storeWith(paths),
    workspacePaths: (input) => toWorkspacePaths(input, PROJECT_DIR, cwd),
    overrideSections: new Set(overrideSections),
  });

describe('resolveRunTarget', () => {
  it('targets a named frame the trie routed elsewhere, rather than its sibling', async () => {
    // Two differently-named dynamic siblings are an `ambiguous_dynamic`
    // conflict, so the trie inserts only one. Matching the loser's id binds its
    // `{Name}` text as a value for the winner's segment, which would otherwise
    // run the wrong frame and leave the conflict unreported — so each named
    // file must target itself, whichever one the trie kept.
    const siblings = [
      '@frames/services/{ServiceName}/index.frame.json',
      '@frames/services/{Team}/index.frame.json',
    ];
    const targeted = await Promise.all(
      siblings.map(async (path) => (await resolve(path, siblings)).documentPath),
    );
    expect(targeted).toEqual(siblings);
  });

  it('resolves a route to its frame document', async () => {
    expect(await resolve('services/checkout', ['@frames/services/checkout.frame.json'])).toEqual({
      routeId: 'services/checkout',
      renderRouteId: 'services/checkout',
      documentPath: '@frames/services/checkout.frame.json',
      params: {},
      viewSourcePath: '@frames/services/checkout.frame.json',
    });
  });

  it('resolves a route served by an index frame', async () => {
    expect(await resolve('services', ['@frames/services/index.frame.json'])).toEqual({
      routeId: 'services',
      renderRouteId: 'services',
      documentPath: '@frames/services/index.frame.json',
      params: {},
      viewSourcePath: '@frames/services/index.frame.json',
    });
  });

  it('resolves `<folder>/index` to the route its index files serve', async () => {
    // `@noemata/index` is the file name without its extension; the route is
    // `@noemata`, and the browser renders nothing at `@noemata/index`.
    const files = ['@frames/@noemata/index.frame.json', '@frames/@noemata/index.page.json'];
    expect(await resolve('@noemata/index', files)).toEqual(await resolve('@noemata', files));
    expect(await resolve('@noemata/index', files.slice(0, 1))).toEqual({
      routeId: '@noemata',
      renderRouteId: '@noemata',
      documentPath: '@frames/@noemata/index.frame.json',
      params: {},
      viewSourcePath: '@frames/@noemata/index.frame.json',
    });
  });

  it('keeps `<folder>/index` for a route or section of that name', async () => {
    const routed = await resolve('docs/index', [
      '@frames/docs/index.frame.json',
      '@frames/docs/index/index.frame.json',
    ]);
    const section = await resolve('docs/index', [
      '@frames/docs/index.frame.json',
      ['@frames/docs/index.page.json', pageWithSections(['index'])],
    ]);
    expect(
      [routed, section].map(({ routeId, documentPath }) => ({ routeId, documentPath })),
    ).toEqual([
      { routeId: 'docs/index', documentPath: '@frames/docs/index/index.frame.json' },
      { routeId: 'docs/index', documentPath: '@frames/docs/index.page.json' },
    ]);
  });

  it('rejects `<folder>/index` when a flat file serves the folder route', async () => {
    await expect(resolve('services/index', ['@frames/services.frame.json'])).rejects.toThrow(
      /No frame or page with id "services\/index"/,
    );
  });

  it('rejects a last segment that the page does not declare as a section', async () => {
    const files: Array<string | [string, FrameFixtureFile]> = [
      '@frames/hub/index.frame.json',
      ['@frames/hub/index.page.json', pageWithSections(['cpu'])],
    ];
    expect(await resolve('hub/cpu', files)).toMatchObject({
      routeId: 'hub/cpu',
      documentPath: '@frames/hub/index.page.json',
    });
    await expect(resolve('hub/memory', files)).rejects.toThrow(
      /No frame or page with id "hub\/memory"/,
    );
  });

  it('resolves a section that only the `--page` override declares', async () => {
    const files: Array<string | [string, FrameFixtureFile]> = [
      '@frames/hub/index.frame.json',
      ['@frames/hub/index.page.json', pageWithSections(['cpu'])],
      '@frames/bare.frame.json',
    ];
    const targets = ['hub/memory', 'bare/memory', 'hub/cpu/memory', 'nope/memory'];
    const resolved = await Promise.all(
      targets.map(async (target) => {
        try {
          const { routeId, documentPath } = await resolve(target, files, PROJECT_DIR, ['memory']);
          return [target, { routeId, documentPath }] as const;
        } catch (error) {
          return [target, (error as Error).message.split('.')[0]] as const;
        }
      }),
    );
    expect(Object.fromEntries(resolved)).toEqual({
      // The override applies to the page of the route above the section.
      'hub/memory': { routeId: 'hub/memory', documentPath: '@frames/hub/index.page.json' },
      // A frame with no page gets the override as its page, sections included.
      'bare/memory': { routeId: 'bare/memory', documentPath: '@frames/bare.frame.json' },
      // A section has no sections under it.
      'hub/cpu/memory': 'No frame or page with id "hub/cpu/memory"',
      'nope/memory': 'No frame or page with id "nope/memory"',
    });
  });

  it('resolves a route to a page when no frame owns it', async () => {
    expect(
      await resolve('services/logs', [
        '@frames/services.frame.json',
        '@frames/services/logs.page.json',
      ]),
    ).toEqual({
      routeId: 'services/logs',
      renderRouteId: 'services/logs',
      documentPath: '@frames/services/logs.page.json',
      params: {},
      viewSourcePath: '@frames/services.frame.json',
    });
  });

  it('prefers a page over a frame at the same id, as route resolution does', async () => {
    expect(
      await resolve('demo', ['@frames/demo.frame.json', '@frames/demo.page.json']),
    ).toMatchObject({ documentPath: '@frames/demo.page.json' });
  });

  it('reports the page for a frame path whose route a page serves', async () => {
    expect(
      await resolve('@frames/demo.frame.json', [
        '@frames/demo.frame.json',
        '@frames/demo.page.json',
      ]),
    ).toEqual({
      routeId: 'demo',
      renderRouteId: 'demo',
      documentPath: '@frames/demo.page.json',
      params: {},
      viewSourcePath: '@frames/demo.frame.json',
    });
  });

  it('accepts a workspace path', async () => {
    expect(
      await resolve('@frames/services/checkout.frame.json', [
        '@frames/services/checkout.frame.json',
      ]),
    ).toEqual({
      routeId: 'services/checkout',
      renderRouteId: 'services/checkout',
      documentPath: '@frames/services/checkout.frame.json',
      params: {},
      viewSourcePath: '@frames/services/checkout.frame.json',
    });
  });

  it('accepts a page path, collapsing the index form to its id', async () => {
    expect(
      await resolve('@frames/services/index.page.json', ['@frames/services/index.page.json']),
    ).toEqual({
      routeId: 'services',
      renderRouteId: 'services',
      documentPath: '@frames/services/index.page.json',
      params: {},
      // A page with no frame in its chain: nothing compiles a view for it.
      viewSourcePath: null,
    });
  });

  it('accepts a cwd-relative path from inside the project', async () => {
    expect(
      await resolve(
        './checkout.frame.json',
        ['@frames/services/checkout.frame.json'],
        `${PROJECT_DIR}/@frames/services`,
      ),
    ).toMatchObject({ documentPath: '@frames/services/checkout.frame.json' });
  });

  it('rejects a path outside the project', async () => {
    await expect(resolve('/elsewhere/other.frame.json', [])).rejects.toThrow(
      /outside the project at \/projects\/demo/,
    );
  });

  it('rejects a path with no document behind it', async () => {
    await expect(resolve('@frames/missing.frame.json', [])).rejects.toThrow(
      /No frame or page at "@frames\/missing.frame.json"/,
    );
  });

  it('names both spellings when an id matches nothing', async () => {
    await expect(resolve('nope', ['@frames/demo.frame.json'])).rejects.toThrow(
      /No frame or page with id "nope".*route.*workspace path/s,
    );
  });

  it('resolves a frame id and reports the params it binds', async () => {
    expect(
      await resolve('services/checkout', [
        [
          '@frames/services/{ServiceName}/index.frame.json',
          {
            title: 't',
            scope: { params: ['ServiceName'] },
            view: { tables: {} },
          },
        ],
        '@frames/services/{ServiceName}/index.page.json',
      ]),
    ).toEqual({
      routeId: 'services/checkout',
      renderRouteId: 'services/{ServiceName}',
      documentPath: '@frames/services/{ServiceName}/index.page.json',
      params: { ServiceName: 'checkout' },
      viewSourcePath: '@frames/services/{ServiceName}/index.frame.json',
    });
  });

  it('binds nothing for a route, so it cannot displace --param', async () => {
    // `matchRoute` binds a `{ServiceName}` segment to that literal text. Passing
    // it on as a value would override the user's `--param` in `run`, and would
    // read as "already supplied" so no live value is sampled — a frame rendered
    // against a service that cannot exist.
    expect(
      await resolve('services/{ServiceName}', [
        [
          '@frames/services/{ServiceName}/index.frame.json',
          {
            title: 't',
            scope: { params: ['ServiceName'] },
            view: { tables: {} },
          },
        ],
      ]),
    ).toEqual({
      routeId: 'services/{ServiceName}',
      renderRouteId: 'services/{ServiceName}',
      documentPath: '@frames/services/{ServiceName}/index.frame.json',
      params: {},
      viewSourcePath: '@frames/services/{ServiceName}/index.frame.json',
    });
  });

  it('rejects a routed file, which renders no frame document of its own', async () => {
    // The nearest frame is a *view source* for the file, not what `run` would
    // render — reporting it would silently render that frame's page instead.
    await expect(
      resolve('notes/readme.md', [
        '@frames/notes/index.frame.json',
        ['@frames/notes/readme.md', '# a note'],
      ]),
    ).rejects.toThrow(/No frame or page with id "notes\/readme.md"/);
  });

  it('treats a dotted route as an id, not a path', async () => {
    expect(await resolve('v1.2/overview', ['@frames/v1.2/overview.frame.json'])).toMatchObject({
      routeId: 'v1.2/overview',
    });
  });
});
