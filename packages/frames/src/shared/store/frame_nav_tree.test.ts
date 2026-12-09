import { describe, it, expect } from 'vitest';
import type { FileEntry } from '@noemata/cwd/file_system';
import type { FrameTree } from './frame_tree.ts';
import { routeHostIn } from './route_hosts.ts';
import { INHERITED_ROUTE_MARK, type RouteSegment } from './frame_id.ts';
import {
  buildRouteTrie,
  matchRoute,
  matchRouteOrSection,
  type RouteMatch,
  type RouteTrie,
} from './route_trie.ts';
import {
  buildFrameNavTree,
  buildInheritedNavRoutes,
  findFrameNavChain,
  findFrameNavLocation,
  frameNavHostLayers,
  isFrameNavHost,
  presentFrameNavTree,
  withInheritedNavRoutes,
  type FrameNavHost,
  type FrameNavNode,
} from './frame_nav_tree.ts';

function treeOf(paths: string[]): FrameTree {
  const entries = new Map<string, FileEntry>();
  for (const path of paths) {
    entries.set(path, { path, hash: 'h' });
  }
  return { entries, overlays: new Map(), packs: new Map() };
}

/** The inherited routes of `host`. */
function inheritedRoutesOf(trie: RouteTrie, host: FrameNavHost): FrameNavNode[] {
  return buildInheritedNavRoutes(
    host.matchedPath,
    frameNavHostLayers(trie, host)!,
    routeHostIn(trie, host.matchedPath) !== null,
  );
}

/** The inherited routes navigation lists for `match`. */
function matchInheritedRoutes(trie: RouteTrie, match: RouteMatch): FrameNavNode[] {
  return match.inherited === null ? [] : inheritedRoutesOf(trie, match.inherited.host);
}

function navTreeOf(paths: string[]): FrameNavNode[] {
  return buildFrameNavTree(buildRouteTrie(treeOf(paths)));
}

/** One `indent + id (kind)` line per node; `param` subtrees marked `→ Name:`. */
function serializeNavTree(nodes: readonly FrameNavNode[], depth = 0): string[] {
  return nodes.flatMap((node) => [
    `${'  '.repeat(depth)}${node.id} (${node.kind})`,
    ...serializeNavTree(node.children, depth + 1),
    ...(node.param
      ? [
          `${'  '.repeat(depth + 1)}→ ${node.param.name}:`,
          ...serializeNavTree([node.param.node], depth + 2),
        ]
      : []),
  ]);
}

describe('buildFrameNavTree', () => {
  it('projects frames, pages, files, and namespace-only groups', () => {
    const nodes = navTreeOf([
      '@frames/services/index.frame.json',
      '@frames/services/overview.page.json',
      '@frames/docs/getting-started.md',
      '@frames/metrics/counters.frame.json',
    ]);

    expect(serializeNavTree(nodes)).toEqual([
      'docs (group)',
      '  docs/getting-started.md (file)',
      'metrics (group)',
      '  metrics/counters (frame)',
      'services (frame)',
      '  services/overview (page)',
    ]);
  });

  it('keeps a dynamic segment off children, as a param subtree', () => {
    const nodes = navTreeOf([
      '@frames/services/index.frame.json',
      '@frames/services/{ServiceName}/index.frame.json',
      '@frames/services/{ServiceName}/logs.page.json',
      '@frames/services/compare.frame.json',
    ]);

    expect(serializeNavTree(nodes)).toEqual([
      'services (frame)',
      '  services/compare (frame)',
      '  → ServiceName:',
      '    services/{ServiceName} (frame)',
      '      services/{ServiceName}/logs (page)',
    ]);
  });

  it('collapses the flat and index forms of a frame onto one node', () => {
    const flat = navTreeOf(['@frames/services.frame.json']);
    const index = navTreeOf(['@frames/services/index.frame.json']);

    expect(serializeNavTree(flat)).toEqual(['services (frame)']);
    expect(serializeNavTree(index)).toEqual(serializeNavTree(flat));
  });

  it('orders children by segment', () => {
    const nodes = navTreeOf([
      '@frames/pack/zeta.frame.json',
      '@frames/pack/alpha.frame.json',
      '@frames/pack/mid.frame.json',
    ]);

    expect(serializeNavTree(nodes)).toEqual([
      'pack (group)',
      '  pack/alpha (frame)',
      '  pack/mid (frame)',
      '  pack/zeta (frame)',
    ]);
  });
});

describe('presentFrameNavTree', () => {
  const labelOf = (node: FrameNavNode) => node.segment;

  it('keeps frames without pages and the groups leading to them', () => {
    const nodes = navTreeOf([
      '@frames/pack/services/{ServiceName}/index.frame.json',
      '@frames/pack/empty/data.frame.json',
      '@frames/pack/docs/guide.md',
    ]);

    // `pack/empty/data` stands in for a view-source frame with no page.
    const isNavigable = (node: FrameNavNode) =>
      node.kind === 'file' || (node.kind === 'frame' && node.id !== 'pack/empty/data');

    expect(serializeNavTree(presentFrameNavTree(nodes, { isNavigable, labelOf }))).toEqual([
      'pack (group)',
      '  pack/docs (group)',
      '    pack/docs/guide.md (file)',
      '  pack/empty (group)',
      '    pack/empty/data (frame)',
      '  pack/services (group)',
      '    → ServiceName:',
      '      pack/services/{ServiceName} (frame)',
    ]);
  });

  it('keeps a parameterized frame without reachable pages', () => {
    const nodes = navTreeOf([
      '@frames/hosts/{HostName}/index.frame.json',
      '@frames/services/{ServiceName}/index.frame.json',
    ]);

    // `hosts/{HostName}` stands in for a parameterized view source with no page.
    const isNavigable = (node: FrameNavNode) =>
      node.kind !== 'group' && node.id !== 'hosts/{HostName}';

    expect(serializeNavTree(presentFrameNavTree(nodes, { isNavigable, labelOf }))).toEqual([
      'hosts (group)',
      '  → HostName:',
      '    hosts/{HostName} (frame)',
      'services (group)',
      '  → ServiceName:',
      '    services/{ServiceName} (frame)',
    ]);
  });

  it('keeps an entity and its child frames without pages', () => {
    const nodes = navTreeOf([
      '@frames/hosts/{HostName}/index.frame.json',
      '@frames/hosts/{HostName}/logs.page.json',
      '@frames/hosts/{HostName}/internals.frame.json',
    ]);

    // The entity is a view source with no page of its own, and one of the
    // routes below it is data-only too.
    const isNavigable = (node: FrameNavNode) =>
      node.kind !== 'group' &&
      node.id !== 'hosts/{HostName}' &&
      node.id !== 'hosts/{HostName}/internals';

    expect(serializeNavTree(presentFrameNavTree(nodes, { isNavigable, labelOf }))).toEqual([
      'hosts (group)',
      '  → HostName:',
      '    hosts/{HostName} (frame)',
      '      hosts/{HostName}/internals (frame)',
      '      hosts/{HostName}/logs (page)',
    ]);
  });

  it('sorts groups and destinations together, followed by routed files', () => {
    const nodes = navTreeOf([
      '@frames/pack/readme.md',
      '@frames/pack/overview.page.json',
      '@frames/pack/sources/data.frame.json',
      '@frames/pack/hub.frame.json',
    ]);

    // `pack/sources` is a namespace: a waypoint that only opens up.
    const isNavigable = (node: FrameNavNode) => node.kind !== 'group';

    expect(serializeNavTree(presentFrameNavTree(nodes, { isNavigable, labelOf }))).toEqual([
      'pack (group)',
      '  pack/hub (frame)',
      '  pack/overview (page)',
      '  pack/sources (group)',
      '    pack/sources/data (frame)',
      '  pack/readme.md (file)',
    ]);
  });

  it('orders each group by label, ignoring case', () => {
    const nodes = navTreeOf([
      '@frames/pack/beta.frame.json',
      '@frames/pack/Alpha.frame.json',
      '@frames/pack/alpha_two.frame.json',
      '@frames/pack/Zeta.md',
      '@frames/pack/aardvark.md',
    ]);

    const isNavigable = (node: FrameNavNode) => node.kind !== 'group';

    expect(serializeNavTree(presentFrameNavTree(nodes, { isNavigable, labelOf }))).toEqual([
      'pack (group)',
      '  pack/Alpha (frame)',
      '  pack/alpha_two (frame)',
      '  pack/beta (frame)',
      '  pack/aardvark.md (file)',
      '  pack/Zeta.md (file)',
    ]);
  });

  it('sorts inside a parameterized subtree too', () => {
    const nodes = navTreeOf([
      '@frames/hosts/{HostName}/notes.md',
      '@frames/hosts/{HostName}/index.frame.json',
      '@frames/hosts/{HostName}/metrics.page.json',
      '@frames/hosts/{HostName}/logs.page.json',
    ]);

    const isNavigable = (node: FrameNavNode) => node.kind !== 'group';

    expect(serializeNavTree(presentFrameNavTree(nodes, { isNavigable, labelOf }))).toEqual([
      'hosts (group)',
      '  → HostName:',
      '    hosts/{HostName} (frame)',
      '      hosts/{HostName}/logs (page)',
      '      hosts/{HostName}/metrics (page)',
      '      hosts/{HostName}/notes.md (file)',
    ]);
  });

  it('sorts on the label, not the segment', () => {
    const nodes = navTreeOf(['@frames/pack/zulu.frame.json', '@frames/pack/alpha.frame.json']);

    const titles: Record<string, string> = { 'pack/zulu': 'Apples', 'pack/alpha': 'Zebras' };
    const isNavigable = (node: FrameNavNode) => node.kind !== 'group';
    const titledLabelOf = (node: FrameNavNode) => titles[node.id] ?? node.segment;

    expect(
      serializeNavTree(presentFrameNavTree(nodes, { isNavigable, labelOf: titledLabelOf })),
    ).toEqual(['pack (group)', '  pack/zulu (frame)', '  pack/alpha (frame)']);
  });
});

describe('withInheritedNavRoutes', () => {
  it("sorts a host's inherited routes among its own children by label", () => {
    const trie = buildRouteTrie(
      treeOf([
        '@frames/pack/index.frame.json',
        '@frames/pack/queries.page.json',
        '@frames/pack/tables.page.json',
        '@frames/pack/notes.md',
        '@frames/+/explore/index.page.json',
        '@frames/+/manage/index.page.json',
      ]),
    );
    const [pack] = buildFrameNavTree(trie);
    const rows = withInheritedNavRoutes(
      pack!.children,
      inheritedRoutesOf(trie, { matchedPath: 'pack', params: {} }),
      (node) => node.segment,
    );

    expect(serializeNavTree(rows)).toEqual([
      'pack/+/explore (page)',
      'pack/+/manage (page)',
      'pack/queries (page)',
      'pack/tables (page)',
      'pack/notes.md (file)',
    ]);
  });
});

describe('isFrameNavHost', () => {
  it('lists inherited routes only beneath frames', () => {
    const nodes = navTreeOf([
      '@frames/entity.frame.json',
      '@frames/page.page.json',
      '@frames/readme.md',
      '@frames/group/child.page.json',
    ]);
    expect(Object.fromEntries(nodes.map((node) => [node.id, isFrameNavHost(node)]))).toEqual({
      entity: true,
      group: false,
      page: false,
      'readme.md': false,
    });
  });
});

describe('findFrameNavChain', () => {
  const nodes = navTreeOf([
    '@frames/services/index.frame.json',
    '@frames/services/{ServiceName}/index.frame.json',
    '@frames/services/{ServiceName}/logs.page.json',
  ]);

  it('returns the root-first chain through dynamic segments', () => {
    const chain = findFrameNavChain(nodes, 'services/{ServiceName}/logs');
    expect(chain?.map((node) => node.id)).toEqual([
      'services',
      'services/{ServiceName}',
      'services/{ServiceName}/logs',
    ]);
  });

  it('returns undefined for an id outside the tree', () => {
    expect(findFrameNavChain(nodes, 'services/checkout')).toBeUndefined();
  });
});

/** Like {@link serializeNavTree}, with each node's source id. */
function serializeSources(nodes: readonly FrameNavNode[], depth = 0): string[] {
  return nodes.flatMap((node) => [
    `${'  '.repeat(depth)}${node.id} (${node.kind}) ← ${node.sourceId}`,
    ...serializeSources(node.children, depth + 1),
    ...(node.param ? serializeSources([node.param.node], depth + 1) : []),
  ]);
}

describe('FrameNavNode.sourceId', () => {
  it('equals the id outside inherited routes', () => {
    const nodes = navTreeOf([
      '@frames/services/index.frame.json',
      '@frames/services/{ServiceName}/logs.page.json',
    ]);
    expect(serializeSources(nodes)).toEqual([
      'services (frame) ← services',
      '  services/{ServiceName} (group) ← services/{ServiceName}',
      '    services/{ServiceName}/logs (page) ← services/{ServiceName}/logs',
    ]);
  });
});

describe('buildInheritedNavRoutes', () => {
  const trie = buildRouteTrie(
    treeOf([
      '@frames/services/index.frame.json',
      '@frames/services/{ServiceName}/index.frame.json',
      '@frames/+/detections/index.page.json',
      '@frames/+/detections/{Workflow}/index.page.json',
      '@frames/+/workflows/index.page.json',
      '@frames/services/+/logs/index.page.json',
      '@frames/services/+/workflows/index.frame.json',
    ]),
  );
  const routesOf = (host: FrameNavHost) => serializeSources(inheritedRoutesOf(trie, host));

  it('lists every layer on the host path, each route listed under the file that serves it', () => {
    // `services/+/workflows` holds only a frame, so the root layer's page
    // serves the route and names it.
    expect(
      routesOf({ matchedPath: 'services/{ServiceName}', params: { ServiceName: 'checkout' } }),
    ).toEqual([
      'services/{ServiceName}/+/detections (page) ← +/detections',
      '  services/{ServiceName}/+/detections/{Workflow} (page) ← +/detections/{Workflow}',
      'services/{ServiceName}/+/logs (page) ← services/+/logs',
      'services/{ServiceName}/+/workflows (frame) ← +/workflows',
    ]);
  });

  it('lists only pages below a layer frame at the root, which has no frame', () => {
    const unrooted = buildRouteTrie(
      treeOf([
        '@frames/+/manage/index.frame.json',
        '@frames/+/manage/index.page.json',
        '@frames/+/manage/queries/index.page.json',
        '@frames/+/explore/index.page.json',
        '@frames/+/explore/metrics/index.page.json',
        '@frames/+/explore/metrics/README.md',
        '@frames/+/tools/runs/index.frame.json',
        '@frames/+/tools/runs/index.page.json',
      ]),
    );
    expect(serializeSources(inheritedRoutesOf(unrooted, { matchedPath: '', params: {} }))).toEqual([
      '+/manage (frame) ← +/manage',
      '  +/manage/queries (page) ← +/manage/queries',
      '+/tools (group) ← +/tools',
      '  +/tools/runs (frame) ← +/tools/runs',
    ]);
    expect(routesOf({ matchedPath: '', params: {} })).toEqual([]);
  });
});

describe('frameNavHostLayers', () => {
  const trie = buildRouteTrie(
    treeOf([
      '@frames/services/{ServiceName}/index.frame.json',
      '@frames/services/redis/index.frame.json',
      '@frames/services/redis/+/keys/index.page.json',
      '@frames/+/detections/index.page.json',
    ]),
  );
  const layersOf = (routeId: string, params: Record<string, string>) =>
    frameNavHostLayers(trie, { matchedPath: routeId, params })?.map((layer) => layer.routeId) ??
    null;

  it('finds the layers a static route holds and its dynamic sibling does not', () => {
    expect(layersOf('services/redis', {})).toEqual(['services/redis', '']);
    expect(layersOf('services/{ServiceName}', { ServiceName: 'checkout' })).toEqual(['']);
    expect(
      inheritedRoutesOf(trie, { matchedPath: 'services/redis', params: {} }).map((node) => node.id),
    ).toEqual(['services/redis/+/detections', 'services/redis/+/keys']);
  });

  it('refuses unbound params and inherited routes', () => {
    expect(layersOf('services/{ServiceName}', {})).toBeNull();
    expect(layersOf('+/detections', {})).toBeNull();
  });
});

describe('findFrameNavLocation', () => {
  it('marks the page of an open section or its matching route folder', () => {
    const trie = buildRouteTrie(
      treeOf([
        '@frames/services/index.frame.json',
        '@frames/services/{ServiceName}/index.frame.json',
        '@frames/services/{ServiceName}/index.page.json',
        '@frames/+/detections/index.frame.json',
        '@frames/+/detections/index.page.json',
        '@frames/+/detections/workflows/{WorkflowName}/index.page.json',
      ]),
    );
    const nodes = buildFrameNavTree(trie);
    const locate = (segments: RouteSegment[]) => {
      const match = matchRouteOrSection(trie, segments)!;
      const location = findFrameNavLocation(nodes, matchInheritedRoutes(trie, match), match);
      return location && { chain: location.chain.map(({ id }) => id), params: location.params };
    };
    expect(locate(['services', 'checkout', 'logs'])).toEqual({
      chain: ['services', 'services/{ServiceName}'],
      params: { ServiceName: 'checkout' },
    });
    expect(locate(['services', 'checkout', INHERITED_ROUTE_MARK, 'detections', 'alerts'])).toEqual({
      chain: ['services', 'services/{ServiceName}', 'services/{ServiceName}/+/detections'],
      params: { ServiceName: 'checkout' },
    });
    expect(locate([INHERITED_ROUTE_MARK, 'detections', 'workflows'])).toEqual({
      chain: ['+/detections', '+/detections/workflows'],
      params: {},
    });
  });

  const trie = buildRouteTrie(
    treeOf([
      '@frames/services/index.frame.json',
      '@frames/services/{ServiceName}/index.frame.json',
      '@frames/+/detections/index.frame.json',
      '@frames/+/detections/index.page.json',
    ]),
  );
  const nodes = buildFrameNavTree(trie);
  const locate = (segments: RouteSegment[]) => {
    const match = matchRoute(trie, segments)!;
    const location = findFrameNavLocation(nodes, matchInheritedRoutes(trie, match), match);
    return location && { ids: location.chain.map((node) => node.id), params: location.params };
  };

  it('marks the matched route', () => {
    expect(locate(['services', 'checkout'])).toEqual({
      ids: ['services', 'services/{ServiceName}'],
      params: { ServiceName: 'checkout' },
    });
  });

  it('marks an inherited route below its host', () => {
    expect(locate(['services', 'checkout', INHERITED_ROUTE_MARK, 'detections'])).toEqual({
      ids: ['services', 'services/{ServiceName}', 'services/{ServiceName}/+/detections'],
      params: { ServiceName: 'checkout' },
    });
    expect(locate([INHERITED_ROUTE_MARK, 'detections'])).toEqual({
      ids: ['+/detections'],
      params: {},
    });
  });
  it.each(['docs', 'docs/intro'])('marks nothing below non-frame host %s', (host) => {
    const groupTrie = buildRouteTrie(
      treeOf(['@frames/docs/intro.page.json', '@frames/+/detections/index.page.json']),
    );
    const match = matchRoute(groupTrie, [...host.split('/'), INHERITED_ROUTE_MARK, 'detections'])!;
    expect(
      findFrameNavLocation(
        buildFrameNavTree(groupTrie),
        matchInheritedRoutes(groupTrie, match),
        match,
      ),
    ).toBeNull();
  });
});
