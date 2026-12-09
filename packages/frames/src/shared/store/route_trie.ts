import type { FramePaths } from '@noemata/frames-store/frame_paths.ts';
import {
  FRAME_EXTENSION,
  MARKDOWN_EXTENSION,
  PAGE_EXTENSION,
  pathFolders,
  pathToFileId,
  pathToFrameDocumentId,
  pathToPageId,
  pathToRouteLocation,
  WORKFLOWS_EXTENSION,
} from '@noemata/frames-store/get_frame_paths.ts';
import {
  encodeFrameIdSegments,
  INHERITED_ROUTE_MARK,
  isRouteText,
  type RouteSegment,
} from './frame_id.ts';
import {
  formatDynamicSegment,
  INHERITED_ROUTE_SEGMENT,
  inheritedSegmentCount,
  parseDynamicSegment,
} from './route_segment.ts';

/**
 * A node in the route trie. Static path segments live in `children`
 * keyed by their literal value; a single dynamic segment (authored as
 * `{ColumnName}`) lives in `dynamic`. `framePath` is the stored
 * workspace path of the `*.frame.json` at this node; `pagePath` the
 * `*.page.json`; `filePath` a rendered file (e.g. `*.md`). Each is present only
 * when such a file actually exists here (namespace-only nodes — e.g. a literal
 * `trace` directory with no file — have none). A node is a renderable leaf when
 * it has any of them.
 */
export interface RouteTrieNode {
  children: Map<string, RouteTrieNode>;
  dynamic?: { paramName: string; node: RouteTrieNode };
  /**
   * The `+` directory at this node: a layer of inherited routes. Kept out of
   * {@link children}, so no path segment, decoded `+` included, walks into it.
   */
  layer?: RouteTrieNode;
  /** Whether a folder exists at this node's path. */
  folder: boolean;
  framePath?: string;
  pagePath?: string;
  filePath?: string;
  /**
   * The routes {@link descendantFrameRoutes} returned for this node and the
   * frame document id it was called with. Absent until the first call. The
   * trie does not change after it is built.
   */
  descendants?: { frameDocumentId: string; routes: readonly DescendantFrameRoute[] };
}

/**
 * An authoring conflict detected while building the trie. These never
 * block resolution (the trie still builds, keeping the first-seen
 * entry); they are surfaced by validation so the UI can flag them.
 */
export type RouteTrieConflict =
  | {
      kind: 'ambiguous_dynamic';
      routeId: string;
      existing: string;
      incoming: string;
      paths: string[];
    }
  | { kind: 'duplicate_frame'; routeId: string; paths: string[] }
  | { kind: 'duplicate_page'; routeId: string; paths: string[] }
  | { kind: 'nested_inherited_route'; routeId: string; document: 'frame' | 'page'; path: string }
  | RouteLayoutConflict;

/** A flat frame, page, or workflow file that conflicts with a `{Name}` folder. */
export interface RouteLayoutConflict {
  kind: 'dynamic_segment_file' | 'flat_instance_file';
  routeId: string;
  document: 'frame' | 'page' | 'workflows';
  path: string;
}

export interface RouteTrie {
  root: RouteTrieNode;
  conflicts: RouteTrieConflict[];
}

/** One frame node along a matched route, ordered root-first (leaf last). */
export interface RouteChainEntry {
  /**
   * Route at this node: a segment that binds a param is written `{Name}`, so
   * a concrete override at `services/checkout` has route
   * `services/{ServiceName}`.
   */
  routeId: string;
  /**
   * Path of the trie nodes to this node, which keeps a static folder's text
   * (`services/checkout`). The store keys revisions and dependencies by it.
   */
  matchedPath: string;
  /**
   * Frame id at this node (e.g. `services/checkout`) — segment-encoded,
   * so it round-trips back through {@link splitFrameId}.
   */
  frameId: string;
  /** Frame id of the `*.frame.json` at this node: the document {@link framePath} holds. */
  frameDocumentId: string;
  /** Stored workspace path of this frame's file. */
  framePath: string;
  /**
   * Page id of the `*.page.json` sharing this node's route; absent when no page
   * file sits there. A page present here serves the node's route.
   */
  pageId?: string;
  /** Stored workspace path of the page {@link pageId} names. */
  pagePath?: string;
  /** Path params bound up to and including this node, **decoded**. */
  params: Record<string, string>;
}

export interface RouteMatch {
  /** Route of the matched leaf (e.g. `services/{ServiceName}`); see {@link RouteChainEntry.routeId}. */
  routeId: string;
  /** Matched path of the leaf; see {@link RouteChainEntry.matchedPath}. */
  matchedPath: string;
  /**
   * Frame id of the matched leaf — segment-encoded, so it round-trips
   * back through {@link splitFrameId}.
   */
  frameId: string;
  /**
   * Page id of the `*.page.json` serving the leaf; `undefined` when the leaf
   * renders a frame's own page. The view in either case comes from the deepest
   * entry in {@link chain}.
   */
  pageId?: string;
  /** Stored workspace path of the page {@link pageId} names. */
  pagePath?: string;
  /**
   * Workspace path when the leaf is a rendered file (e.g. `*.md`); `undefined`
   * otherwise. The deepest {@link chain} entry (if any) is the nearest frame the
   * file renders within.
   */
  filePath?: string;
  /**
   * Path params bound along the route, **decoded**, plus params bound by
   * scope-chain frames. Matching a *pattern* id binds each `{Name}` segment to
   * that literal placeholder text, so a caller that needs real values must
   * split the two — see {@link splitBoundParams}.
   */
  params: Record<string, string>;
  /** Applicable frames by route depth, ordered from the root to the view source. */
  chain: RouteChainEntry[];
  /** The host and layers of an inherited route; `null` for every other route. */
  inherited: InheritedRouteMatch | null;
  /**
   * The trailing segment this match did not consume, when the page at the match
   * may declare it in `children`; `null` when the path matched a node outright.
   *
   * A **candidate** only: the trie holds paths, so whether the page actually
   * declares this key is settled by whoever loads that page document. A caller
   * that ignores this field sees exactly the routes files define.
   */
  section: string | null;
}

/**
 * Host and layer paths matched for an inherited route.
 */
export interface InheritedRouteMatch {
  /** Route above `+`; empty at the workspace root. */
  host: {
    /** Host route, or `''` at the root. */
    routeId: string;
    /** Matched path of the host, or `''` at the root. */
    matchedPath: string;
    /** Host frame ID, or `''` at the root. */
    frameId: string;
    /** Decoded params bound by the host route. */
    params: Record<string, string>;
  };
  /** Candidate host routes to check for layers, deepest first. */
  layers: string[];
  /** Matched route below `+`. */
  path: string;
}

/** {@link RouteMatch.params} split by whether a real value was bound. */
export interface SplitRouteParams {
  /** Params a concrete segment bound, e.g. `{ ServiceName: 'checkout' }`. */
  bound: Record<string, string>;
  /**
   * Params whose segment was matched as its own `{Name}` placeholder — the
   * caller named the pattern, so nothing bound them. A workflow has no value
   * to supply for these; a CLI target has one still to sample.
   */
  unbound: string[];
}

/**
 * Split {@link RouteMatch.params} into real bindings and placeholders. Matching
 * a route (`services/{ServiceName}`) binds each dynamic segment to its own
 * literal text, which is a route that names no instance — passing that text on
 * as a value yields an auto-WHERE matching nothing, or a param that looks
 * supplied and so is never sampled.
 */
export function splitBoundParams(params: Record<string, string>): SplitRouteParams {
  const bound: Record<string, string> = {};
  const unbound: string[] = [];
  for (const [column, value] of Object.entries(params)) {
    if (parseDynamicSegment(value) === null) {
      bound[column] = value;
    } else {
      unbound.push(column);
    }
  }
  return { bound, unbound };
}

/** Returns the page ID and path for `pagePath`. */
function pageOf(pagePath: string | undefined): { pageId?: string; pagePath?: string } {
  return pagePath === undefined ? {} : { pageId: pathToPageId(pagePath), pagePath };
}

/** Returns whether `id` contains multiple inherited-route segments. */
function nestsInheritedRoute(id: string): boolean {
  return inheritedSegmentCount(id) > 1;
}

/** The chain entry for a frame at `framePath`, reached by `position` and `concrete`. */
function chainEntry(
  position: RoutePosition,
  concrete: readonly RouteSegment[],
  framePath: string,
  pagePath: string | undefined,
): RouteChainEntry {
  return {
    routeId: position.route.join('/'),
    matchedPath: position.pattern.join('/'),
    frameId: encodeFrameIdSegments(concrete),
    frameDocumentId: pathToFrameDocumentId(framePath),
    framePath,
    ...pageOf(pagePath),
    params: position.params,
  };
}

function emptyNode(): RouteTrieNode {
  return { children: new Map(), folder: false };
}

/**
 * Walk `id` segment by segment from `root`, creating nodes as needed, and return
 * the target node. A `{Column}` segment is the (single) dynamic child; a
 * differently-named dynamic sibling is an `ambiguous_dynamic` conflict and
 * returns `null` (the caller skips the file so it can't corrupt the node).
 */
function insertSegments(
  root: RouteTrieNode,
  id: string,
  path: string,
  conflicts: RouteTrieConflict[],
): RouteTrieNode | null {
  const segments = id === '' ? [] : id.split('/');
  let node = root;
  for (const segment of segments) {
    if (segment === INHERITED_ROUTE_SEGMENT) {
      node = node.layer ??= emptyNode();
      continue;
    }
    const paramName = parseDynamicSegment(segment);
    if (paramName !== null) {
      if (node.dynamic === undefined) {
        node.dynamic = { paramName, node: emptyNode() };
      } else if (node.dynamic.paramName !== paramName) {
        conflicts.push({
          kind: 'ambiguous_dynamic',
          routeId: id,
          existing: node.dynamic.paramName,
          incoming: paramName,
          paths: [path],
        });
        return null;
      }
      node = node.dynamic.node;
    } else {
      let child = node.children.get(segment);
      if (child === undefined) {
        child = emptyNode();
        node.children.set(segment, child);
      }
      node = child;
    }
  }
  return node;
}

/** A descendant frame route and the parameter columns bound by its segments. */
export interface DescendantFrameRoute {
  id: string;
  params: string[];
}

/**
 * Returns descendant frame routes that bind at least one parameter below
 * `frameDocumentId`. Use an empty string for the root. Returns an empty array when the
 * route does not match a trie node. Inherited `+` routes are not descendants.
 */
export function descendantFrameRoutes(
  trie: RouteTrie,
  frameDocumentId: string,
): readonly DescendantFrameRoute[] {
  let node: RouteTrieNode | undefined = trie.root;
  for (const segment of frameDocumentId === '' ? [] : frameDocumentId.split('/')) {
    const param = parseDynamicSegment(segment);
    node = param === null ? node.children.get(segment) : node.dynamic?.node;
    if (node === undefined) {
      return [];
    }
  }
  if (node.descendants?.frameDocumentId !== frameDocumentId) {
    node.descendants = { frameDocumentId, routes: collectDescendantRoutes(node, frameDocumentId) };
  }
  return node.descendants.routes;
}

function collectDescendantRoutes(
  node: RouteTrieNode,
  frameDocumentId: string,
): DescendantFrameRoute[] {
  const routes: DescendantFrameRoute[] = [];
  const visit = (current: RouteTrieNode, id: string, params: string[]): void => {
    for (const [segment, child] of [...current.children.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      const childId = id === '' ? segment : `${id}/${segment}`;
      if (child.framePath !== undefined && params.length > 0) {
        routes.push({ id: childId, params });
      }
      visit(child, childId, params);
    }
    if (current.dynamic !== undefined) {
      const { paramName, node: child } = current.dynamic;
      const segment = formatDynamicSegment(paramName);
      const childId = id === '' ? segment : `${id}/${segment}`;
      const bound = [...params, paramName];
      if (child.framePath !== undefined) {
        routes.push({ id: childId, params: bound });
      }
      visit(child, childId, bound);
    }
  };
  visit(node, frameDocumentId, []);
  return routes;
}

/**
 * Returns the static child segments beside each `{Name}` segment in `segments`.
 * For example, `checkout` is returned for `ServiceName` when
 * `services/checkout` exists beside `services/{ServiceName}`. A matching value
 * selects the concrete route instead of the pattern.
 */
export function routeOverrideSegments(
  trie: RouteTrie,
  segments: readonly RouteSegment[],
): Map<string, string[]> {
  const overrides = new Map<string, string[]>();
  const walk = routeWalk(trie, segments);
  if (walk === null) {
    return overrides;
  }
  let level = [walk.start];
  for (const segment of walk.segments) {
    const paramName = isRouteText(segment) ? parseDynamicSegment(segment) : null;
    if (paramName !== null) {
      const values = level
        .flatMap((position) => position.nodes)
        .filter((node) => node.dynamic?.paramName === paramName)
        .flatMap((node) => [...node.children.keys()]);
      overrides.set(paramName, [...new Set([...(overrides.get(paramName) ?? []), ...values])]);
    }
    level = level.flatMap((position) => nextPositions(position, segment));
  }
  return overrides;
}

/**
 * Build a route trie from the paths of a frame tree. `*.frame.json`,
 * `*.page.json`, and rendered file (`*.md`) entries participate; each is
 * converted to its frame, page or file id and inserted segment by segment, recording its
 * path on the target node (`framePath` / `pagePath` / `filePath`). For frames
 * and pages the flat (`x.frame.json`) and index (`x/index.frame.json`) forms
 * collapse to the same node, so a second form is a `duplicate_frame` /
 * `duplicate_page` conflict; file ids keep their extension and have no index
 * form.
 *
 * Pure and I/O-free: it reads only the already-fetched tree, so route
 * resolution never loads a definition. The frame-vs-page same-id conflict
 * (a page colliding with a frame that has a page) needs the frame's `page`
 * value and so is detected in {@link validateRoute}, not here.
 */
export function buildRouteTrie(tree: FramePaths): RouteTrie {
  const root = emptyNode();
  const conflicts: RouteTrieConflict[] = [];

  for (const path of tree.entries.keys()) {
    if (path.endsWith(`.${FRAME_EXTENSION}`)) {
      const frameDocumentId = pathToFrameDocumentId(path);
      if (nestsInheritedRoute(frameDocumentId)) {
        conflicts.push({
          kind: 'nested_inherited_route',
          routeId: frameDocumentId,
          document: 'frame',
          path,
        });
        continue;
      }
      const node = insertSegments(root, frameDocumentId, path, conflicts);
      if (node === null) {
        continue;
      }
      if (node.framePath !== undefined && node.framePath !== path) {
        conflicts.push({
          kind: 'duplicate_frame',
          routeId: frameDocumentId,
          paths: [node.framePath, path],
        });
      }
      node.framePath = path;
    } else if (path.endsWith(`.${PAGE_EXTENSION}`)) {
      const pageId = pathToPageId(path);
      if (nestsInheritedRoute(pageId)) {
        conflicts.push({ kind: 'nested_inherited_route', routeId: pageId, document: 'page', path });
        continue;
      }
      const node = insertSegments(root, pageId, path, conflicts);
      if (node === null) {
        continue;
      }
      if (node.pagePath !== undefined && node.pagePath !== path) {
        conflicts.push({ kind: 'duplicate_page', routeId: pageId, paths: [node.pagePath, path] });
      }
      node.pagePath = path;
    } else if (path.endsWith(`.${MARKDOWN_EXTENSION}`)) {
      // A file id keeps its extension, so it can never collide with a frame or
      // page id at the same node (no flat/index duplicate form either).
      const fileId = pathToFileId(path);
      const node = insertSegments(root, fileId, path, conflicts);
      if (node === null) {
        continue;
      }
      node.filePath = path;
    }
  }

  const folders = new Set([...tree.entries.keys()].flatMap((path) => pathFolders(path)));
  markFolders(root, '', folders);
  conflicts.push(...layoutConflicts(tree, folders));
  return { root, conflicts };
}

/** Sets {@link RouteTrieNode.folder} on `node`, at `path`, and on every node below it. */
function markFolders(node: RouteTrieNode, path: string, folders: ReadonlySet<string>): void {
  node.folder = path === '' || folders.has(path);
  const below = (segment: string) => (path === '' ? segment : `${path}/${segment}`);
  for (const [segment, child] of node.children) {
    markFolders(child, below(segment), folders);
  }
  if (node.dynamic !== undefined) {
    markFolders(node.dynamic.node, below(formatDynamicSegment(node.dynamic.paramName)), folders);
  }
  if (node.layer !== undefined) {
    markFolders(node.layer, below(INHERITED_ROUTE_SEGMENT), folders);
  }
}

const LAYOUT_DOCUMENTS = [
  ['frame', FRAME_EXTENSION],
  ['page', PAGE_EXTENSION],
  ['workflows', WORKFLOWS_EXTENSION],
] as const;

/** Returns layout conflicts in the frame tree. */
function layoutConflicts(tree: FramePaths, folders: ReadonlySet<string>): RouteLayoutConflict[] {
  // Parents of folders that match a `{Name}` segment.
  const dynamicParents = new Set(
    [...folders].flatMap((folder) => {
      const segments = folder.split('/');
      return parseDynamicSegment(segments.at(-1)!) === null
        ? []
        : [segments.slice(0, -1).join('/')];
    }),
  );
  return [...tree.entries.keys()].flatMap((path): RouteLayoutConflict[] => {
    const document = LAYOUT_DOCUMENTS.find(([, extension]) => path.endsWith(`.${extension}`))?.[0];
    if (document === undefined) {
      return [];
    }
    const { id, file } = pathToRouteLocation(path);
    if (!file) {
      return [];
    }
    const segments = id.split('/');
    if (parseDynamicSegment(segments.at(-1)!) !== null) {
      return [{ kind: 'dynamic_segment_file', routeId: id, document, path }];
    }
    return folders.has(id) && dynamicParents.has(segments.slice(0, -1).join('/'))
      ? [{ kind: 'flat_instance_file', routeId: id, document, path }]
      : [];
  });
}

/** Matches decoded URL segments against the route trie, preferring static routes and backtracking to dynamic routes. */
export function matchRoute(trie: RouteTrie, segments: readonly RouteSegment[]): RouteMatch | null {
  const walk = routeWalk(trie, segments);
  if (walk === null) {
    return null;
  }
  const leaf = findLeaf(walk.start, walk.segments);
  if (leaf === null) {
    return null;
  }
  const pagePath = leaf.nodes.find((node) => node.pagePath !== undefined)?.pagePath;
  const frames = walkFrames(walk, 'route');
  return {
    routeId: leaf.route.join('/'),
    matchedPath: leaf.pattern.join('/'),
    frameId: encodeFrameIdSegments([...walk.concrete, ...walk.segments]),
    ...pageOf(pagePath),
    filePath: leaf.nodes.find((node) => node.filePath !== undefined)?.filePath,
    params: boundParams(leaf.params, frames),
    chain: frames.flatMap((depth) => depth.slice(0, 1)),
    inherited:
      walk.inherited === null
        ? null
        : { ...walk.inherited, path: leaf.pattern.slice(walk.start.pattern.length).join('/') },
    section: null,
  };
}

/** Returns every frame whose scope applies to `segments`, ordered by route depth. */
export function matchScopeChain(
  trie: RouteTrie,
  segments: readonly RouteSegment[],
): RouteChainEntry[] {
  const walk = routeWalk(trie, segments);
  if (walk === null || findLeaf(walk.start, walk.segments) === null) {
    return [];
  }
  return walkFrames(walk, 'route').flatMap((depth) => depth.reverse());
}

/** Returns the deepest frame hosting a route or file location, or `null` when none applies. */
export function matchHost(
  trie: RouteTrie,
  segments: readonly RouteSegment[],
  last: LastSegment,
): RouteChainEntry | null {
  return matchHostChain(trie, segments, last).at(-1) ?? null;
}

/**
 * Returns the frames hosting a route or file location, outermost first. Each
 * frame is the host {@link matchHost} returns at its depth, and the last one is
 * the deepest host. The list is empty when no frame applies.
 */
export function matchHostChain(
  trie: RouteTrie,
  segments: readonly RouteSegment[],
  last: LastSegment,
): RouteChainEntry[] {
  const walk = routeWalk(trie, segments);
  return walk === null ? [] : walkFrames(walk, last).flatMap((depth) => depth.slice(0, 1));
}

/** Whether the last segment identifies a route or a file. */
export type LastSegment = 'route' | 'file';

/**
 * The trie nodes one pattern path reaches. An inherited route's position holds
 * one node per `+` layer; every other position holds one node.
 */
interface RoutePosition {
  nodes: RouteTrieNode[];
  /** Matched path segments, keeping a static folder's text. */
  pattern: string[];
  /** Route segments, with `{Name}` for a segment that binds a param. */
  route: string[];
  params: Record<string, string>;
  /** Match kind at this position. */
  step: 'folder' | 'name' | 'value' | 'shadowed';
}

/** Returns static and dynamic child positions for `segment`, in match order. */
function nextPositions(position: RoutePosition, segment: RouteSegment): RoutePosition[] {
  if (!isRouteText(segment) || segment === '') {
    return [];
  }
  // Use the first dynamic param name across layers. Layers with another name
  // are excluded by the `ambiguous_dynamic` conflict.
  const paramName = position.nodes.find((node) => node.dynamic !== undefined)?.dynamic?.paramName;
  const bound =
    paramName === undefined ? position.params : { ...position.params, [paramName]: segment };
  const next: RoutePosition[] = [];
  const staticNodes = position.nodes.flatMap((node) => {
    const child = node.children.get(segment);
    return child === undefined ? [] : [child];
  });
  // A static folder binds the sibling `{Name}` param. A flat file does not.
  const folder = staticNodes.some((node) => node.folder);
  if (staticNodes.length > 0) {
    next.push({
      nodes: staticNodes,
      pattern: [...position.pattern, segment],
      route: [
        ...position.route,
        folder && paramName !== undefined ? formatDynamicSegment(paramName) : segment,
      ],
      params: folder ? bound : position.params,
      step: folder ? 'folder' : 'name',
    });
  }
  if (paramName !== undefined) {
    next.push({
      nodes: position.nodes.flatMap((node) =>
        node.dynamic?.paramName === paramName ? [node.dynamic.node] : [],
      ),
      pattern: [...position.pattern, formatDynamicSegment(paramName)],
      route: [...position.route, formatDynamicSegment(paramName)],
      params: bound,
      step: staticNodes.length > 0 && !folder ? 'shadowed' : 'value',
    });
  }
  return next;
}

/** Returns matching trie positions at each segment, in match order. */
function positionsAlong(
  start: RoutePosition,
  segments: readonly RouteSegment[],
): RoutePosition[][] {
  const levels: RoutePosition[][] = [];
  let current = [start];
  for (const segment of segments) {
    current = current.flatMap((position) => nextPositions(position, segment));
    levels.push(current);
  }
  return levels;
}

/** Finds the first matching position that contains a frame, page, or file. */
function findLeaf(
  position: RoutePosition,
  segments: readonly RouteSegment[],
): RoutePosition | null {
  if (segments.length === 0) {
    return position.nodes.some(
      (node) =>
        node.framePath !== undefined || node.pagePath !== undefined || node.filePath !== undefined,
    )
      ? position
      : null;
  }
  for (const next of nextPositions(position, segments[0]!)) {
    const leaf = findLeaf(next, segments.slice(1));
    if (leaf !== null) {
      return leaf;
    }
  }
  return null;
}

/** Returns frames at one route depth that can host the location. */
function framesAt(
  level: readonly RoutePosition[],
  concrete: readonly RouteSegment[],
  last: LastSegment | null,
): RouteChainEntry[] {
  return level.flatMap((position) => {
    const covers =
      last === null
        ? position.step !== 'name'
        : position.step === 'folder' ||
          position.step === 'name' ||
          (position.step === 'value' && last === 'route');
    if (!covers) {
      return [];
    }
    const framePath = position.nodes.find((node) => node.framePath !== undefined)?.framePath;
    if (framePath === undefined) {
      return [];
    }
    const pagePath = position.nodes.find((node) => node.pagePath !== undefined)?.pagePath;
    return [chainEntry(position, concrete, framePath, pagePath)];
  });
}

/** A route's path through the trie, split at an inherited route's `+`. */
interface RouteWalk {
  /** Where the leaf search starts: the root, or the `+` layers of an inherited route's host. */
  start: RoutePosition;
  /** Segments before {@link start}: an inherited route's host and its `+`. */
  concrete: RouteSegment[];
  /** Segments below {@link start}. */
  segments: readonly RouteSegment[];
  /** Host frames of an inherited route, per segment. */
  hostFrames: RouteChainEntry[][];
  inherited: Omit<InheritedRouteMatch, 'path'> | null;
}

/** Separates an inherited route's host path from its `+` layers. */
function routeWalk(trie: RouteTrie, segments: readonly RouteSegment[]): RouteWalk | null {
  const root: RoutePosition = {
    nodes: [trie.root],
    pattern: [],
    route: [],
    params: {},
    step: 'folder',
  };
  const split = segments.indexOf(INHERITED_ROUTE_MARK);
  if (split === -1) {
    return {
      start: root,
      concrete: [],
      segments,
      hostFrames: [],
      inherited: null,
    };
  }
  // The host holds no separator: `split` is the first one.
  const hostConcrete = segments.slice(0, split).filter(isRouteText);
  const hosts = hostPaths(trie.root, hostConcrete);
  const host = hosts[0];
  if (host === undefined) {
    return null;
  }
  const layers = layersOf(hosts);
  if (layers.layers.length === 0) {
    return null;
  }
  // The host is the route before `+`, so its last segment is a route segment.
  const hostFrames = coveringFrames(positionsAlong(root, hostConcrete), hostConcrete, 'route');
  const hostParams = boundParams(host.params, hostFrames);
  return {
    start: {
      nodes: layers.layers.map((layer) => layer.node),
      pattern: [...host.pattern, INHERITED_ROUTE_SEGMENT],
      route: [...host.route, INHERITED_ROUTE_SEGMENT],
      params: hostParams,
      step: 'folder',
    },
    concrete: [...hostConcrete, INHERITED_ROUTE_MARK],
    segments: segments.slice(split + 1),
    hostFrames,
    inherited: {
      host: {
        routeId: host.route.join('/'),
        matchedPath: host.pattern.join('/'),
        frameId: encodeFrameIdSegments(hostConcrete),
        params: hostParams,
      },
      layers: layers.routeIds,
    },
  };
}

/** Builds the host frames of a route or file location, per depth. */
function walkFrames(walk: RouteWalk, last: LastSegment): RouteChainEntry[][] {
  return [
    ...walk.hostFrames,
    ...coveringFrames(
      positionsAlong(walk.start, walk.segments),
      walk.segments,
      last,
      walk.concrete,
    ),
  ];
}

/** Returns covering frames for each level of `levels`; the last level ends the location. */
function coveringFrames(
  levels: readonly RoutePosition[][],
  segments: readonly RouteSegment[],
  last: LastSegment,
  prefix: readonly RouteSegment[] = [],
): RouteChainEntry[][] {
  return levels.map((level, depth) =>
    framesAt(
      level,
      [...prefix, ...segments.slice(0, depth + 1)],
      depth === levels.length - 1 ? last : null,
    ),
  );
}

/**
 * Adds params bound by `frames` that `params` lacks, in root-first match order.
 * A nested concrete folder such as `services/redis/get` binds `Operation` only
 * through `services/{ServiceName}/{Operation}`.
 */
function boundParams(
  params: Record<string, string>,
  frames: readonly RouteChainEntry[][],
): Record<string, string> {
  const bound = { ...params };
  for (const frame of frames.flat()) {
    for (const [name, value] of Object.entries(frame.params)) {
      bound[name] ??= value;
    }
  }
  return bound;
}

/** Trie nodes and params for one path that matches the host. */
interface HostPath {
  nodes: RouteTrieNode[];
  pattern: string[];
  route: string[];
  params: Record<string, string>;
}

/** Returns matching trie paths for the host segments. */
function hostPaths(root: RouteTrieNode, segments: readonly string[]): HostPath[] {
  const paths: HostPath[] = [];
  const walk = (nodes: RouteTrieNode[], position: RoutePosition): void => {
    if (nodes.length - 1 === segments.length) {
      paths.push({
        nodes,
        pattern: position.pattern,
        route: position.route,
        params: position.params,
      });
      return;
    }
    for (const next of nextPositions(position, segments[nodes.length - 1]!)) {
      walk([...nodes, next.nodes[0]!], next);
    }
  };
  walk([root], { nodes: [root], pattern: [], route: [], params: {}, step: 'folder' });
  return paths;
}

/** A `+` layer, with the route of the node that holds it (`''` at the root). */
export interface InheritedLayer {
  routeId: string;
  node: RouteTrieNode;
}

/**
 * Returns the inherited-route layers of the matching host paths, deepest first,
 * and every route on those paths that could hold one.
 */
function layersOf(paths: readonly HostPath[]): { layers: InheritedLayer[]; routeIds: string[] } {
  const byDepth: Array<Array<{ node: RouteTrieNode; routeId: string }>> = [];
  const seen = new Set<RouteTrieNode>();
  for (const path of paths) {
    path.nodes.forEach((node, depth) => {
      if (seen.has(node)) {
        return;
      }
      seen.add(node);
      (byDepth[depth] ??= []).push({ node, routeId: path.pattern.slice(0, depth).join('/') });
    });
  }
  const ordered = byDepth.reverse().flatMap((level) => level ?? []);
  return {
    layers: ordered.flatMap(({ node, routeId }) =>
      node.layer === undefined ? [] : [{ routeId, node: node.layer }],
    ),
    routeIds: ordered.map(({ routeId }) => routeId),
  };
}

/** Returns the inherited-route layers serving a host path, deepest first. */
export function inheritedLayers(
  trie: RouteTrie,
  hostSegments: readonly string[],
): InheritedLayer[] {
  return layersOf(hostPaths(trie.root, hostSegments)).layers;
}

/** Matches a route or, if no route exists, a section on the page at its parent path. */
export function matchRouteOrSection(
  trie: RouteTrie,
  segments: readonly RouteSegment[],
): RouteMatch | null {
  const matched = matchRoute(trie, segments);
  if (matched !== null || segments.length < 2) {
    return matched;
  }
  const key = segments[segments.length - 1]!;
  // An empty trailing segment is a trailing slash, not a section key — the
  // grammar admits none, and `matchRoute` rejects one for the same reason. The
  // inherited-route separator is not a key either.
  if (!isRouteText(key) || key === '') {
    return null;
  }
  const host = matchRoute(trie, segments.slice(0, -1));
  if (host === null || host.pagePath === undefined) {
    return null;
  }
  return { ...host, section: key };
}
