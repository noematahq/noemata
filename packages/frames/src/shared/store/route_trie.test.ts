import { describe, it, expect } from 'vitest';
import type { FileEntry } from '@noemata/cwd/file_system';
import type { FrameTree } from './frame_tree.ts';
import { INHERITED_ROUTE_MARK, parseFrameId, splitFrameId } from './frame_id.ts';
import {
  buildRouteTrie,
  descendantFrameRoutes,
  matchHost,
  matchRoute,
  matchRouteOrSection,
  matchScopeChain,
  type RouteMatch,
} from './route_trie.ts';

function treeOf(paths: string[]): FrameTree {
  const entries = new Map<string, FileEntry>();
  for (const path of paths) {
    entries.set(path, { path, hash: 'h' });
  }
  return { entries, overlays: new Map(), packs: new Map() };
}

function framePath(id: string): string {
  return `@frames/${id}/index.frame.json`;
}

function pagePath(id: string): string {
  return `@frames/${id}.page.json`;
}

function indexPagePath(id: string): string {
  return `@frames/${id}/index.page.json`;
}

describe('matchRoute', () => {
  it('matches a top-level static frame', () => {
    const trie = buildRouteTrie(treeOf([framePath('services')]));
    const match = matchRoute(trie, ['services']);
    expect(match).toMatchObject({
      routeId: 'services',
      params: {},
    });
    expect(match!.chain.map((c) => c.frameId)).toEqual(['services']);
  });

  it('binds a dynamic segment by its param name', () => {
    const trie = buildRouteTrie(
      treeOf([framePath('services'), framePath('services/{ServiceName}')]),
    );
    const match = matchRoute(trie, ['services', 'checkout']);
    expect(match).toMatchObject({
      routeId: 'services/{ServiceName}',
      params: { ServiceName: 'checkout' },
    });
    expect(match!.chain.map((c) => c.frameId)).toEqual(['services', 'services/checkout']);
    expect(match!.chain.at(-1)!.params).toEqual({ ServiceName: 'checkout' });
  });

  it('prefers a static child over the dynamic one, and still binds the param', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services'),
        framePath('services/{ServiceName}'),
        framePath('services/checkout'),
      ]),
    );

    const staticMatch = matchRoute(trie, ['services', 'checkout']);
    expect(staticMatch).toMatchObject({
      routeId: 'services/{ServiceName}',
      matchedPath: 'services/checkout',
      params: { ServiceName: 'checkout' },
    });

    const dynamicMatch = matchRoute(trie, ['services', 'payments']);
    expect(dynamicMatch).toMatchObject({
      routeId: 'services/{ServiceName}',
      params: { ServiceName: 'payments' },
    });
  });

  it('resolves a literal segment interleaved between params', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services'),
        framePath('services/{ServiceName}'),
        framePath('services/{ServiceName}/trace/{TraceId}'),
      ]),
    );
    const match = matchRoute(trie, ['services', 'checkout', 'trace', 'abc123']);
    expect(match).toMatchObject({
      routeId: 'services/{ServiceName}/trace/{TraceId}',
      params: { ServiceName: 'checkout', TraceId: 'abc123' },
    });
    // `trace` is a namespace node with no frame file → not a breadcrumb.
    expect(match!.chain.map((c) => c.frameId)).toEqual([
      'services',
      'services/checkout',
      'services/checkout/trace/abc123',
    ]);
  });

  it('backtracks past a static override that does not define the deeper path', () => {
    // `services/checkout` overrides the service page, but only the dynamic
    // subtree defines `.../trace/{TraceId}`. A trace under checkout must
    // still resolve via the dynamic branch.
    const trie = buildRouteTrie(
      treeOf([
        framePath('services/{ServiceName}'),
        framePath('services/checkout'),
        framePath('services/{ServiceName}/trace/{TraceId}'),
      ]),
    );

    // The override wins for the service page itself.
    expect(matchRoute(trie, ['services', 'checkout'])).toMatchObject({
      routeId: 'services/{ServiceName}',
      matchedPath: 'services/checkout',
      params: { ServiceName: 'checkout' },
    });

    // A trace under checkout falls back to the dynamic subtree.
    const trace = matchRoute(trie, ['services', 'checkout', 'trace', 'abc']);
    expect(trace).toMatchObject({
      routeId: 'services/{ServiceName}/trace/{TraceId}',
      params: { ServiceName: 'checkout', TraceId: 'abc' },
    });
    // `services/checkout` is still the frame at its own depth, so it is the
    // crumb, and the frame it shadows joins the scope.
    expect({
      chain: trace!.chain.map((c) => c.frameDocumentId),
      scope: matchScopeChain(trie, ['services', 'checkout', 'trace', 'abc']).map(
        (c) => c.frameDocumentId,
      ),
    }).toEqual({
      chain: ['services/checkout', 'services/{ServiceName}/trace/{TraceId}'],
      scope: [
        'services/{ServiceName}',
        'services/checkout',
        'services/{ServiceName}/trace/{TraceId}',
      ],
    });
  });

  it('returns null for a namespace node with no frame file', () => {
    const trie = buildRouteTrie(treeOf([framePath('services/{ServiceName}/trace/{TraceId}')]));
    expect(matchRoute(trie, ['services', 'checkout', 'trace'])).toBeNull();
    expect(matchRoute(trie, ['services', 'checkout', 'trace', 'abc'])).not.toBeNull();
  });

  it('returns null for an empty segment', () => {
    const trie = buildRouteTrie(treeOf([framePath('services')]));
    expect(matchRoute(trie, ['services', ''])).toBeNull();
  });

  it('returns null when no static or dynamic child matches', () => {
    const trie = buildRouteTrie(treeOf([framePath('services')]));
    expect(matchRoute(trie, ['unknown'])).toBeNull();
  });

  it('matches the flat frame form identically to the index form', () => {
    const trie = buildRouteTrie(treeOf(['@frames/services/checkout.frame.json']));
    expect(matchRoute(trie, ['services', 'checkout'])).toMatchObject({
      routeId: 'services/checkout',
      chain: [{ frameDocumentId: 'services/checkout' }],
    });
  });
  // `matchRoute` takes decoded segments and reports frame ids, so those ids
  // must be re-encoded — otherwise a param value containing a `/` splits the id
  // into extra segments on the way back out, and every consumer (breadcrumb
  // hrefs, recents, the agent view, a notebook `frame` fence) inherits an id
  // that addresses a different route than the one that was matched.
  it('reports frame ids that round-trip back to the segments matched', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services/{ServiceName}'),
        framePath('services/{ServiceName}/operations/{Operation}'),
      ]),
    );
    const segments = ['services', 'checkout', 'operations', 'oteldemo.CheckoutService/PlaceOrder'];
    const match = matchRoute(trie, segments)!;

    expect(match.frameId).toBe(
      'services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder',
    );
    expect(splitFrameId(match.frameId)).toEqual(segments);
    expect(match.chain.map((c) => c.frameId)).toEqual([
      'services/checkout',
      'services/checkout/operations/oteldemo.CheckoutService%2FPlaceOrder',
    ]);
    // Params stay decoded — they bind query placeholders, not URL segments.
    expect(match.params).toEqual({
      ServiceName: 'checkout',
      Operation: 'oteldemo.CheckoutService/PlaceOrder',
    });
  });
});

describe('matchScopeChain', () => {
  const trie = buildRouteTrie(
    treeOf([
      framePath('services'),
      framePath('services/{ServiceName}'),
      framePath('services/redis'),
      framePath('services/{ServiceName}/traces/{TraceId}'),
    ]),
  );
  const scopeIds = (segments: string[]) =>
    matchScopeChain(trie, segments).map((entry) => entry.frameDocumentId);

  it('is the route chain for a parameterized route', () => {
    expect(scopeIds(['services', 'checkout', 'traces', 'abc'])).toEqual([
      'services',
      'services/{ServiceName}',
      'services/{ServiceName}/traces/{TraceId}',
    ]);
  });

  it('adds the parameterized frame a concrete override shadows', () => {
    expect(scopeIds(['services', 'redis'])).toEqual([
      'services',
      'services/{ServiceName}',
      'services/redis',
    ]);
  });

  it('is empty when nothing matches', () => {
    expect(scopeIds(['nowhere'])).toEqual([]);
  });
});

describe('matchHost', () => {
  /** Lists each location's frame and frame host. */
  function hosts(paths: string[], locations: string[]): Record<string, string | null> {
    const trie = buildRouteTrie(treeOf(paths));
    return Object.fromEntries(
      locations.map((location) => {
        const [id, last] = location.endsWith(' (file)')
          ? [location.slice(0, -' (file)'.length), 'file' as const]
          : [location, 'route' as const];
        const host = matchHost(trie, id.split('/'), last);
        return [location, host === null ? null : `${host.frameDocumentId} @ ${host.frameId}`];
      }),
    );
  }

  it('selects the deepest frame that hosts each location', () => {
    const services = [framePath('services'), framePath('services/{ServiceName}')];
    expect({
      concrete: hosts([...services, framePath('services/redis')], ['services/redis']),
      dynamic: hosts(services, ['services/redis', 'services/redis/deeper']),
      parent: hosts(
        [framePath('services'), pagePath('services/{ServiceName}/logs')],
        ['services/redis'],
      ),
    }).toEqual({
      concrete: { 'services/redis': 'services/redis @ services/redis' },
      dynamic: {
        'services/redis': 'services/{ServiceName} @ services/redis',
        'services/redis/deeper': 'services/{ServiceName} @ services/redis',
      },
      parent: { 'services/redis': 'services @ services' },
    });
  });

  it("uses a file's own frame ID without binding a {Name} segment", () => {
    const services = [framePath('services'), framePath('services/{ServiceName}')];
    expect(
      hosts(
        [...services, '@frames/services/reports.frame.json'],
        ['services/alerts (file)', 'services/reports (file)', 'services/redis/alerts (file)'],
      ),
    ).toEqual({
      'services/alerts (file)': 'services @ services',
      'services/reports (file)': 'services/reports @ services/reports',
      'services/redis/alerts (file)': 'services/{ServiceName} @ services/redis',
    });
  });

  it('finds no host where no frame sits at or above the location', () => {
    expect(hosts([framePath('services')], ['hosts/web'])).toEqual({ 'hosts/web': null });
  });
});

describe('matchRoute with a flat file beside a {Name} folder', () => {
  it('hosts a flat file beside a {Name} folder on the parent frame', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services'),
        framePath('services/{ServiceName}'),
        pagePath('services/map'),
      ]),
    );
    const match = matchRoute(trie, ['services', 'map']);
    expect({
      pageId: match!.pageId,
      params: match!.params,
      chain: match!.chain.map((entry) => entry.frameDocumentId),
      scope: matchScopeChain(trie, ['services', 'map']).map((entry) => entry.frameDocumentId),
    }).toEqual({
      pageId: 'services/map',
      params: {},
      chain: ['services'],
      scope: ['services'],
    });
  });
});

describe('matchRoute with a folder that fills a {Name} segment', () => {
  it('hosts a page in a value folder through its {Name} frame', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services'),
        framePath('services/{ServiceName}'),
        pagePath('services/redis/latency'),
      ]),
    );
    const match = matchRoute(trie, ['services', 'redis', 'latency']);
    expect({
      params: match!.params,
      chain: match!.chain.map((entry) => `${entry.frameDocumentId} @ ${entry.frameId}`),
      scope: matchScopeChain(trie, ['services', 'redis', 'latency']).map(
        (entry) => entry.frameDocumentId,
      ),
    }).toEqual({
      params: { ServiceName: 'redis' },
      chain: ['services @ services', 'services/{ServiceName} @ services/redis'],
      scope: ['services', 'services/{ServiceName}'],
    });
  });
});

describe('buildRouteTrie conflicts', () => {
  it('flags two differently-named dynamic siblings as ambiguous', () => {
    const trie = buildRouteTrie(
      treeOf([framePath('services/{ServiceName}'), framePath('services/{ServiceId}')]),
    );
    expect(trie.conflicts.some((c) => c.kind === 'ambiguous_dynamic')).toBe(true);
  });

  it('flags a flat file at a {Name} segment', () => {
    const trie = buildRouteTrie(
      treeOf([
        '@frames/services/{ServiceName}.frame.json',
        '@frames/services/{ServiceName}/trace/{TraceId}/index.frame.json',
        '@frames/services/{ServiceName}/alerts.workflows.json',
      ]),
    );
    expect(trie.conflicts).toEqual([
      {
        kind: 'dynamic_segment_file',
        routeId: 'services/{ServiceName}',
        document: 'frame',
        path: '@frames/services/{ServiceName}.frame.json',
      },
    ]);
  });

  it('flags a flat file at a folder that fills a {Name} segment', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services/{ServiceName}'),
        pagePath('services/redis'),
        '@frames/services/redis.workflows.json',
        pagePath('services/redis/latency'),
        // A flat file with no folder of its own belongs to `services`.
        pagePath('services/map'),
      ]),
    );
    expect(
      trie.conflicts.map((conflict) => ({
        kind: conflict.kind,
        path: 'path' in conflict ? conflict.path : null,
      })),
    ).toEqual([
      { kind: 'flat_instance_file', path: '@frames/services/redis.page.json' },
      { kind: 'flat_instance_file', path: '@frames/services/redis.workflows.json' },
    ]);
  });

  it('flags a frame defined at the same id by both flat and index forms', () => {
    const trie = buildRouteTrie(
      treeOf(['@frames/services.frame.json', '@frames/services/index.frame.json']),
    );
    expect(trie.conflicts.some((c) => c.kind === 'duplicate_frame')).toBe(true);
    // Resolution still works despite the conflict.
    expect(matchRoute(trie, ['services'])).not.toBeNull();
  });

  it('flags a page defined at the same id by both flat and index forms', () => {
    const trie = buildRouteTrie(
      treeOf(['@frames/services.page.json', '@frames/services/index.page.json']),
    );
    expect(trie.conflicts.some((c) => c.kind === 'duplicate_page')).toBe(true);
  });
});

describe('matchRoute with page files', () => {
  it('renders a page at its own id over the nearest frame ancestor', () => {
    // `services/index.frame.json` is the view source; `services/foo.page.json`
    // borrows it at a sibling route. The frame chain carries the view source;
    // the leaf is page-served.
    const trie = buildRouteTrie(treeOf([framePath('services'), pagePath('services/foo')]));
    const match = matchRoute(trie, ['services', 'foo']);
    expect(match).toMatchObject({
      routeId: 'services/foo',
      frameId: 'services/foo',
      pagePath: '@frames/services/foo.page.json',
      params: {},
    });
    expect(match!.chain.map((c) => c.frameDocumentId)).toEqual(['services']);
  });

  it('serves a page co-located with a data-only frame at the same id', () => {
    const trie = buildRouteTrie(treeOf([framePath('services'), pagePath('services')]));
    const match = matchRoute(trie, ['services']);
    expect(match).toMatchObject({
      routeId: 'services',
      frameId: 'services',
      pagePath: '@frames/services.page.json',
    });
    // The frame at the same id is the view source (and the only chain entry).
    expect(match!.chain.map((c) => c.frameDocumentId)).toEqual(['services']);
  });

  it('binds inherited dynamic params for a page under a parameterized frame', () => {
    const trie = buildRouteTrie(
      treeOf([framePath('services/{ServiceName}'), pagePath('services/{ServiceName}/logs')]),
    );
    const match = matchRoute(trie, ['services', 'checkout', 'logs']);
    expect(match).toMatchObject({
      routeId: 'services/{ServiceName}/logs',
      frameId: 'services/checkout/logs',
      pagePath: '@frames/services/{ServiceName}/logs.page.json',
      params: { ServiceName: 'checkout' },
    });
    expect(match!.chain.map((c) => c.frameDocumentId)).toEqual(['services/{ServiceName}']);
  });

  it('leaves pagePath undefined for a plain frame leaf', () => {
    const trie = buildRouteTrie(treeOf([framePath('services')]));
    expect(matchRoute(trie, ['services'])!.pagePath).toBeUndefined();
  });

  it('carries each chain frame the page sharing its id, when there is one', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services'),
        pagePath('services'),
        framePath('services/{ServiceName}'),
        pagePath('services/{ServiceName}/logs'),
      ]),
    );
    const match = matchRoute(trie, ['services', 'checkout', 'logs']);
    expect(match!.chain.map((c) => [c.frameDocumentId, c.pagePath])).toEqual([
      ['services', '@frames/services.page.json'],
      ['services/{ServiceName}', undefined],
    ]);
  });

  it('reports the id of each document beside the route it serves', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services'),
        pagePath('services'),
        framePath('services/{ServiceName}'),
        pagePath('services/{ServiceName}/logs'),
      ]),
    );
    const match = matchRoute(trie, ['services', 'checkout', 'logs'])!;
    expect({
      routeId: match.routeId,
      frameId: match.frameId,
      pageId: match.pageId,
      pagePath: match.pagePath,
      chain: match.chain.map(({ routeId, frameId, frameDocumentId, pageId }) => ({
        routeId,
        frameId,
        frameDocumentId,
        pageId,
      })),
    }).toEqual({
      routeId: 'services/{ServiceName}/logs',
      frameId: 'services/checkout/logs',
      pageId: 'services/{ServiceName}/logs',
      pagePath: '@frames/services/{ServiceName}/logs.page.json',
      chain: [
        {
          routeId: 'services',
          frameId: 'services',
          frameDocumentId: 'services',
          pageId: 'services',
        },
        {
          routeId: 'services/{ServiceName}',
          frameId: 'services/checkout',
          frameDocumentId: 'services/{ServiceName}',
          pageId: undefined,
        },
      ],
    });
  });
});

describe('matchRoute — file leaves', () => {
  function filePath(id: string): string {
    return `@frames/${id}.md`;
  }

  it('matches a top-level file with no frame chain', () => {
    const trie = buildRouteTrie(treeOf([filePath('notes')]));
    const match = matchRoute(trie, ['notes.md']);
    expect(match).toMatchObject({
      routeId: 'notes.md',
      frameId: 'notes.md',
      filePath: '@frames/notes.md',
      params: {},
    });
    expect(match!.chain).toEqual([]);
  });

  it('carries the nearest frame in the chain as the view source', () => {
    const trie = buildRouteTrie(treeOf([framePath('services'), filePath('services/notes')]));
    const match = matchRoute(trie, ['services', 'notes.md']);
    expect(match).toMatchObject({
      routeId: 'services/notes.md',
      filePath: '@frames/services/notes.md',
    });
    expect(match!.chain.map((c) => c.frameId)).toEqual(['services']);
  });

  it('resolves the pattern path through a parameterized ancestor', () => {
    const trie = buildRouteTrie(
      treeOf([framePath('services/{ServiceName}'), filePath('services/{ServiceName}/notes')]),
    );
    const match = matchRoute(trie, ['services', 'checkout', 'notes.md']);
    expect(match).toMatchObject({
      routeId: 'services/{ServiceName}/notes.md',
      frameId: 'services/checkout/notes.md',
      // The file lives in the literal `{ServiceName}` dir, not `checkout`.
      filePath: '@frames/services/{ServiceName}/notes.md',
      params: { ServiceName: 'checkout' },
    });
    expect(match!.chain.map((c) => c.frameId)).toEqual(['services/checkout']);
  });

  it('keeps the file extension in the id, so it never collides with a frame', () => {
    const trie = buildRouteTrie(treeOf([framePath('notes'), filePath('notes')]));
    expect(matchRoute(trie, ['notes'])).toMatchObject({ routeId: 'notes', filePath: undefined });
    expect(matchRoute(trie, ['notes.md'])).toMatchObject({
      routeId: 'notes.md',
      filePath: '@frames/notes.md',
    });
  });

  it('leaves filePath undefined for a frame or page leaf', () => {
    const trie = buildRouteTrie(treeOf([framePath('services'), pagePath('services/logs')]));
    expect(matchRoute(trie, ['services'])!.filePath).toBeUndefined();
    expect(matchRoute(trie, ['services', 'logs'])!.filePath).toBeUndefined();
  });
});

describe('matchRouteOrSection', () => {
  const trie = buildRouteTrie(
    treeOf([framePath('hub'), pagePath('hub'), framePath('hub/detail'), pagePath('hub/detail')]),
  );

  it('reports the trailing segment as a section of the page above it', () => {
    expect(matchRouteOrSection(trie, ['hub', 'cpu'])).toMatchObject({
      routeId: 'hub',
      frameId: 'hub',
      section: 'cpu',
    });
  });

  it('leaves a path a file defines alone', () => {
    expect(matchRouteOrSection(trie, ['hub', 'detail'])).toMatchObject({
      routeId: 'hub/detail',
      section: null,
    });
  });

  it('drops only one segment, since a section holds no sections', () => {
    expect(matchRouteOrSection(trie, ['hub', 'cpu', 'deeper'])).toBeNull();
  });

  it('offers no section under a route no page serves', () => {
    const frameOnly = buildRouteTrie(treeOf([framePath('hub')]));
    expect(matchRouteOrSection(frameOnly, ['hub', 'cpu'])).toBeNull();
  });

  it('lets a dynamic sibling win the segment, so it never reads as a section', () => {
    const dynamic = buildRouteTrie(
      treeOf([framePath('services'), pagePath('services'), framePath('services/{ServiceName}')]),
    );
    expect(matchRouteOrSection(dynamic, ['services', 'checkout'])).toMatchObject({
      routeId: 'services/{ServiceName}',
      params: { ServiceName: 'checkout' },
      section: null,
    });
  });

  it("keeps a concrete override from swallowing its dynamic sibling's subtree", () => {
    // `services/checkout` overrides the leaf; `services/{ServiceName}/trace` is
    // defined only under the dynamic branch. Answering from `checkout`'s
    // sections would report a dead route.
    const overridden = buildRouteTrie(
      treeOf([
        framePath('services'),
        framePath('services/{ServiceName}'),
        pagePath('services/checkout'),
        framePath('services/{ServiceName}/trace'),
      ]),
    );
    expect(matchRouteOrSection(overridden, ['services', 'checkout', 'trace'])).toMatchObject({
      routeId: 'services/{ServiceName}/trace',
      section: null,
    });
  });

  it('reads a trailing slash as no route rather than an empty section', () => {
    expect(matchRouteOrSection(trie, ['hub', ''])).toBeNull();
  });

  it('matches what matchRoute does whenever a file defines the route', () => {
    expect(matchRouteOrSection(trie, ['hub'])).toEqual(matchRoute(trie, ['hub']));
  });
});

describe('matchRoute — inherited routes', () => {
  /** Serializes match IDs without params or chain paths. */
  function serializeInherited(match: RouteMatch | null) {
    return (
      match && {
        routeId: match.routeId,
        frameId: match.frameId,
        pageId: match.pageId,
        params: match.params,
        chain: match.chain.map(({ routeId, frameDocumentId }) => ({ routeId, frameDocumentId })),
        inherited: match.inherited,
      }
    );
  }

  const ROOT_LAYER = [
    framePath('services'),
    framePath('services/{ServiceName}'),
    framePath('+/detections'),
    pagePath('+/detections'),
    framePath('+/detections/{Workflow}'),
    indexPagePath('+/detections/{Workflow}'),
  ];

  it("matches the root layer under a host, after the host's frames", () => {
    const trie = buildRouteTrie(treeOf(ROOT_LAYER));
    expect(
      serializeInherited(
        matchRoute(trie, ['services', 'checkout', INHERITED_ROUTE_MARK, 'detections', 'errors']),
      ),
    ).toEqual({
      routeId: 'services/{ServiceName}/+/detections/{Workflow}',
      frameId: 'services/checkout/+/detections/errors',
      pageId: '+/detections/{Workflow}',
      params: { ServiceName: 'checkout', Workflow: 'errors' },
      chain: [
        { routeId: 'services', frameDocumentId: 'services' },
        { routeId: 'services/{ServiceName}', frameDocumentId: 'services/{ServiceName}' },
        { routeId: 'services/{ServiceName}/+/detections', frameDocumentId: '+/detections' },
        {
          routeId: 'services/{ServiceName}/+/detections/{Workflow}',
          frameDocumentId: '+/detections/{Workflow}',
        },
      ],
      inherited: {
        host: {
          routeId: 'services/{ServiceName}',
          matchedPath: 'services/{ServiceName}',
          frameId: 'services/checkout',
          params: { ServiceName: 'checkout' },
        },
        layers: ['services/{ServiceName}', 'services', ''],
        path: 'detections/{Workflow}',
      },
    });
  });

  it('serves the root layer at the workspace root', () => {
    const trie = buildRouteTrie(treeOf(ROOT_LAYER));
    expect(serializeInherited(matchRoute(trie, [INHERITED_ROUTE_MARK, 'detections']))).toEqual({
      routeId: '+/detections',
      frameId: '+/detections',
      pageId: '+/detections',
      params: {},
      chain: [{ routeId: '+/detections', frameDocumentId: '+/detections' }],
      inherited: {
        host: { routeId: '', matchedPath: '', frameId: '', params: {} },
        layers: [''],
        path: 'detections',
      },
    });
  });

  it("uses a deeper layer's page with the root layer's frame", () => {
    const trie = buildRouteTrie(
      treeOf([...ROOT_LAYER, pagePath('services/{ServiceName}/+/detections')]),
    );
    const match = matchRoute(trie, ['services', 'checkout', INHERITED_ROUTE_MARK, 'detections']);
    expect({
      pageId: match?.pageId,
      frames: match?.chain.map((entry) => entry.frameDocumentId),
    }).toEqual({
      pageId: 'services/{ServiceName}/+/detections',
      frames: ['services', 'services/{ServiceName}', '+/detections'],
    });
    // Other hosts keep the root layer's page.
    expect(matchRoute(trie, [INHERITED_ROUTE_MARK, 'detections'])?.pageId).toBe('+/detections');
  });

  it('tries static segments before dynamic segments across layers', () => {
    const trie = buildRouteTrie(
      treeOf([
        ...ROOT_LAYER,
        pagePath('+/detections/errors'),
        indexPagePath('services/{ServiceName}/+/detections/{Workflow}'),
      ]),
    );
    expect(
      matchRoute(trie, ['services', 'checkout', INHERITED_ROUTE_MARK, 'detections', 'errors'])
        ?.pageId,
    ).toBe('+/detections/errors');
    expect(
      matchRoute(trie, ['services', 'checkout', INHERITED_ROUTE_MARK, 'detections', 'latency'])
        ?.pageId,
    ).toBe('services/{ServiceName}/+/detections/{Workflow}');
  });

  it('includes the shadowed route layer for a concrete host', () => {
    const trie = buildRouteTrie(
      treeOf([
        ...ROOT_LAYER,
        framePath('services/payment'),
        pagePath('services/{ServiceName}/+/detections'),
      ]),
    );
    const match = matchRoute(trie, ['services', 'payment', INHERITED_ROUTE_MARK, 'detections']);
    expect({
      pageId: match?.pageId,
      host: match?.inherited?.host.matchedPath,
      layers: match?.inherited?.layers,
    }).toEqual({
      pageId: 'services/{ServiceName}/+/detections',
      host: 'services/payment',
      layers: ['services/payment', 'services/{ServiceName}', 'services', ''],
    });
  });

  it('returns no match for unknown hosts and hosts without a layer', () => {
    const trie = buildRouteTrie(treeOf(ROOT_LAYER));
    expect(matchRoute(trie, ['hosts', 'web-01', INHERITED_ROUTE_MARK, 'detections'])).toBeNull();
    expect(
      matchRoute(trie, ['services', 'checkout', INHERITED_ROUTE_MARK, 'workflows']),
    ).toBeNull();
    const noLayer = buildRouteTrie(treeOf([framePath('services')]));
    expect(matchRoute(noLayer, ['services', INHERITED_ROUTE_MARK, 'detections'])).toBeNull();
  });

  it("scopes an inherited route by the host's frames and the frames below `+`", () => {
    const trie = buildRouteTrie(treeOf([...ROOT_LAYER, framePath('services/payment')]));
    expect(
      matchScopeChain(trie, ['services', 'payment', INHERITED_ROUTE_MARK, 'detections']).map(
        (entry) => entry.frameDocumentId,
      ),
    ).toEqual(['services', 'services/{ServiceName}', 'services/payment', '+/detections']);
  });

  it('never walks a decoded `+` value into a layer', () => {
    const trie = buildRouteTrie(
      treeOf([
        framePath('services/{ServiceName}'),
        framePath('services/+/detections'),
        pagePath('services/+/detections'),
      ]),
    );
    expect(matchRoute(trie, parseFrameId('services/%2B/detections'))).toBeNull();
    expect(
      matchRoute(trie, parseFrameId('services/+/detections'))?.inherited?.host.matchedPath,
    ).toBe('services');
  });

  it('reads an encoded `+` or a `-` as a param value', () => {
    const trie = buildRouteTrie(treeOf(ROOT_LAYER));
    expect(
      ['services/%2B', 'services/-'].map((id) => {
        const match = matchRoute(trie, parseFrameId(id));
        return [match?.matchedPath, match?.params];
      }),
    ).toEqual([
      ['services/{ServiceName}', { ServiceName: '+' }],
      ['services/{ServiceName}', { ServiceName: '-' }],
    ]);
  });

  it('excludes files inside nested `+` directories', () => {
    const nested = pagePath('+/detections/+/extra');
    const trie = buildRouteTrie(treeOf([...ROOT_LAYER, nested]));
    expect(trie.conflicts).toEqual([
      {
        kind: 'nested_inherited_route',
        routeId: '+/detections/+/extra',
        document: 'page',
        path: nested,
      },
    ]);
  });
});

describe('descendantFrameRoutes', () => {
  const trie = buildRouteTrie(
    treeOf([
      framePath('@otel'),
      framePath('@otel/services'),
      framePath('@otel/services/{ServiceName}'),
      framePath('@otel/services/{ServiceName}/operations/{Operation}'),
      framePath('@otel/services/redis'),
      framePath('@otel/hosts/{HostName}'),
      pagePath('@otel/traces'),
      framePath('@noemata'),
      framePath('+/detections/{Workflow}'),
      framePath('@otel/+/incidents/{IncidentId}'),
    ]),
  );

  it('lists descendant routes and their parameter columns', () => {
    expect(descendantFrameRoutes(trie, '@otel')).toEqual([
      { id: '@otel/hosts/{HostName}', params: ['HostName'] },
      { id: '@otel/services/{ServiceName}', params: ['ServiceName'] },
      {
        id: '@otel/services/{ServiceName}/operations/{Operation}',
        params: ['ServiceName', 'Operation'],
      },
    ]);
  });

  it('omits routes outside the parent and routes without parameters', () => {
    expect(descendantFrameRoutes(trie, '@otel/services')).toEqual([
      { id: '@otel/services/{ServiceName}', params: ['ServiceName'] },
      {
        id: '@otel/services/{ServiceName}/operations/{Operation}',
        params: ['ServiceName', 'Operation'],
      },
    ]);
    expect(descendantFrameRoutes(trie, '@noemata')).toEqual([]);
    expect(descendantFrameRoutes(trie, 'missing')).toEqual([]);
  });

  it('omits inherited routes', () => {
    expect(descendantFrameRoutes(trie, '').map((route) => route.id)).not.toContain(
      '+/detections/{Workflow}',
    );
    expect(descendantFrameRoutes(trie, '@otel').map((route) => route.id)).not.toContain(
      '@otel/+/incidents/{IncidentId}',
    );
  });

  it('lists matching routes from the root', () => {
    expect(descendantFrameRoutes(trie, '').map((route) => route.id)).toEqual([
      '@otel/hosts/{HostName}',
      '@otel/services/{ServiceName}',
      '@otel/services/{ServiceName}/operations/{Operation}',
    ]);
  });
});
