import type { InheritedLayer, RouteMatch, RouteTrie, RouteTrieNode } from './route_trie.ts';
import { inheritedLayers } from './route_trie.ts';
import {
  formatDynamicSegment,
  inheritedLayerId,
  inheritedSegmentCount,
  substituteRouteParams,
} from './route_segment.ts';

/**
 * What a nav node routes to, from the route trie:
 * - `frame` — a `*.frame.json`, navigable and the source of a view.
 * - `page` — a `*.page.json`, navigable; borrows the nearest frame's view.
 * - `file` — a routed file leaf (`*.md`), navigable.
 * - `group` — a namespace-only node (a route segment with no file of its own).
 *   Not navigable: it exists to hold children.
 */
export type FrameNavKind = 'group' | 'frame' | 'page' | 'file';

/**
 * One node of the navigable frame hierarchy — a presentation-shaped projection
 * of the route trie. A page's `routes.children` sections have no nodes because
 * the page links to them. Dynamic (`{Param}`) segments do not become nodes of
 * their own. A node carries its dynamic child's subtree as {@link param}; the
 * route requires a concrete value for that parameter.
 */
export interface FrameNavNode {
  /** Route, e.g. `services` or `services/{ServiceName}/logs`. */
  id: string;
  /** This node's own route segment (the dynamic form for a `param` subtree). */
  segment: string;
  kind: FrameNavKind;
  /** Statically-reachable children, in route-segment order until presented. */
  children: FrameNavNode[];
  /**
   * The subtree behind this node's dynamic segment, when it has one — e.g.
   * `services` carries the `{ServiceName}` node. Reaching it needs a concrete
   * param value, so it is kept off {@link children}.
   */
  param?: FrameNavParam;
  /**
   * Route the node's documents are listed under. It equals {@link id},
   * except inside an inherited route, where it is the id within the `+` layer:
   * `+/detections` for `services/{ServiceName}/+/detections`.
   */
  sourceId: string;
}

/** A parameterized subtree: the param to bind, and what it leads to. */
export interface FrameNavParam {
  /** The param bound by the dynamic segment, e.g. `ServiceName`. */
  name: string;
  /** The node reached once the param is bound. */
  node: FrameNavNode;
}

/** A trie node reached by a nav node, with the route its documents are listed under. */
interface NavSource {
  node: RouteTrieNode;
  sourceId: string;
}

function kindOf(node: RouteTrieNode): FrameNavKind {
  if (node.framePath) {
    return 'frame';
  }
  if (node.pagePath) {
    return 'page';
  }
  if (node.filePath) {
    return 'file';
  }
  return 'group';
}

/**
 * Builds a nav node over `sources`, the trie nodes that serve one route. An
 * ordinary route has one source. An inherited route has one per `+` layer,
 * deepest first, and each property comes from the first source that has it,
 * as the route matcher resolves them.
 */
function buildNode(segment: string, id: string, sources: readonly NavSource[]): FrameNavNode {
  const kinds = sources.map((source) => kindOf(source.node));
  const kind = (['frame', 'page', 'file'] as const).find((k) => kinds.includes(k)) ?? 'group';
  const listed =
    sources.find((source) => source.node.pagePath !== undefined) ??
    sources.find((source) => kindOf(source.node) !== 'group') ??
    sources[0]!;

  const dynamic = sources.find((source) => source.node.dynamic !== undefined)?.node.dynamic;
  let param: FrameNavParam | undefined;
  if (dynamic !== undefined) {
    const dynamicSegment = formatDynamicSegment(dynamic.paramName);
    const dynamicSources = sources.flatMap((source) =>
      source.node.dynamic?.paramName === dynamic.paramName
        ? [
            {
              node: source.node.dynamic.node,
              sourceId: joinRouteId(source.sourceId, dynamicSegment),
            },
          ]
        : [],
    );
    param = {
      name: dynamic.paramName,
      node: buildNode(dynamicSegment, `${id}/${dynamicSegment}`, dynamicSources),
    };
  }

  return {
    id,
    segment,
    kind,
    children: buildChildren(id, sources),
    param,
    sourceId: listed.sourceId,
  };
}

/** Appends `segment` to a route; `''` is the root. */
function joinRouteId(id: string, segment: string): string {
  return id === '' ? segment : `${id}/${segment}`;
}

/** Builds the static children of the nodes `sources` name, in route-segment order. */
function buildChildren(id: string, sources: readonly NavSource[]): FrameNavNode[] {
  const segments = [...new Set(sources.flatMap((source) => [...source.node.children.keys()]))];
  return segments
    .sort((a, b) => a.localeCompare(b))
    .map((segment) =>
      buildNode(
        segment,
        joinRouteId(id, segment),
        sources.flatMap((source) => {
          const child = source.node.children.get(segment);
          return child === undefined
            ? []
            : [{ node: child, sourceId: joinRouteId(source.sourceId, segment) }];
        }),
      ),
    );
}

/**
 * Projects a {@link RouteTrie} into the navigable hierarchy shown by the app's
 * navigation. Pure and synchronous: it carries route shape and ids only —
 * titles live in the frame/page documents and are resolved by the caller.
 */
export function buildFrameNavTree(trie: RouteTrie): FrameNavNode[] {
  return buildChildren('', [{ node: trie.root, sourceId: '' }]);
}

/** A route that hosts inherited routes, with values for its dynamic segments. */
export interface FrameNavHost {
  /** Route of the host, e.g. `services/{ServiceName}`, or `''` at the root. */
  matchedPath: string;
  /** Values for the host's dynamic segments, decoded. */
  params: Record<string, string>;
}

/** Whether navigation lists inherited routes below `node`: only frames do. */
export function isFrameNavHost(node: FrameNavNode): boolean {
  return node.kind === 'frame';
}

/**
 * Returns the `+` layers serving `host`, deepest first, or `null` when a
 * dynamic segment has no value or `host` is an inherited route. Layers are
 * found by concrete segments, because a static route can hold a layer that its
 * dynamic sibling does not.
 */
export function frameNavHostLayers(trie: RouteTrie, host: FrameNavHost): InheritedLayer[] | null {
  if (inheritedSegmentCount(host.matchedPath) > 0) {
    return null;
  }
  const segments = substituteRouteParams(host.matchedPath, host.params);
  return segments && inheritedLayers(trie, segments);
}

/**
 * Returns the inherited routes that `layers` serve below the host at
 * `routeId`, as nav nodes. Without `hostView`, a frame hosting the route, a
 * page renders only below a frame in its layer, so the routes keep only the
 * frames, the routes below them, and the groups leading to them.
 */
export function buildInheritedNavRoutes(
  routeId: string,
  layers: readonly InheritedLayer[],
  hostView: boolean,
): FrameNavNode[] {
  const sources = layers.map((layer) => ({
    node: layer.node,
    sourceId: inheritedLayerId(layer.routeId),
  }));
  const routes = buildChildren(inheritedLayerId(routeId), sources);
  return hostView ? routes : routes.flatMap(withoutViewlessPages);
}

/**
 * Returns `node` without the pages that have no frame at or above them, or
 * nothing when no route remains. A frame keeps its subtree, which renders over
 * its view. A page without a frame drops with the routes below it, because
 * keeping them would leave a row that navigation lists under the page's
 * catalog entry.
 */
function withoutViewlessPages(node: FrameNavNode): FrameNavNode[] {
  if (node.kind === 'frame' || node.kind === 'file') {
    return [node];
  }
  if (node.kind === 'page') {
    return [];
  }
  const children = node.children.flatMap(withoutViewlessPages);
  const [paramNode] = node.param ? withoutViewlessPages(node.param.node) : [];
  const param = node.param && paramNode ? { name: node.param.name, node: paramNode } : undefined;
  return children.length === 0 && param === undefined ? [] : [{ ...node, children, param }];
}

/** A concrete route resolved against the nav tree. */
export interface FrameNavMatch {
  /** Root-first chain of nodes, the matched leaf last. */
  chain: FrameNavNode[];
  /** Params bound by the dynamic segments along the way, decoded. */
  params: Record<string, string>;
}

/**
 * How to present a node — neither is a property of the route shape, so the
 * caller supplies both: a frame that exists only as a view source has no page
 * to open, and the label comes from the frame or page document.
 */
export interface FrameNavPresentation {
  isNavigable(node: FrameNavNode): boolean;
  /** The node's displayed label — what "alphabetically" is judged on. */
  labelOf(node: FrameNavNode): string;
}

const LABEL_COLLATOR = new Intl.Collator(undefined, { sensitivity: 'accent' });

/** Sorts siblings by title, ignoring case, with routed Markdown files last. */
function sortFrameNavNodes(
  nodes: readonly FrameNavNode[],
  labelOf: (node: FrameNavNode) => string,
): FrameNavNode[] {
  return [...nodes].sort(
    (a, b) =>
      Number(a.kind === 'file') - Number(b.kind === 'file') ||
      LABEL_COLLATOR.compare(labelOf(a), labelOf(b)) ||
      a.id.localeCompare(b.id),
  );
}

/**
 * Returns the host's children and inherited routes, sorted like
 * {@link presentFrameNavTree} sorts siblings.
 */
export function withInheritedNavRoutes(
  children: readonly FrameNavNode[],
  inherited: readonly FrameNavNode[],
  labelOf: (node: FrameNavNode) => string,
): readonly FrameNavNode[] {
  return inherited.length === 0
    ? children
    : sortFrameNavNodes([...inherited, ...children], labelOf);
}

/**
 * Keeps frames and navigable routes, with the groups and parameterized branches
 * needed to reach them. Frames without reachable pages remain visible so their
 * inherited routes can be expanded.
 *
 * Siblings are sorted by unsubstituted label, ignoring case, with routed
 * Markdown files last. The route breaks ties.
 */
export function presentFrameNavTree(
  nodes: readonly FrameNavNode[],
  presentation: FrameNavPresentation,
): FrameNavNode[] {
  const { isNavigable, labelOf } = presentation;
  const presented = nodes.flatMap((node) => {
    const children = presentFrameNavTree(node.children, presentation);
    const [paramNode] = node.param ? presentFrameNavTree([node.param.node], presentation) : [];
    const param = node.param && paramNode ? { name: node.param.name, node: paramNode } : undefined;
    if (
      !isFrameNavHost(node) &&
      !isNavigable(node) &&
      children.length === 0 &&
      param === undefined
    ) {
      return [];
    }
    return [{ ...node, children, param }];
  });
  return sortFrameNavNodes(presented, labelOf);
}

/**
 * Root-first chain of nav nodes leading to `id` (inclusive), descending through
 * dynamic segments as needed. Returns `undefined` when `id` is not in the tree.
 */
export function findFrameNavChain(
  nodes: readonly FrameNavNode[],
  id: string,
): FrameNavNode[] | undefined {
  for (const node of nodes) {
    if (node.id === id) {
      return [node];
    }
    if (id.startsWith(`${node.id}/`)) {
      const candidates = node.param ? [...node.children, node.param.node] : node.children;
      const rest = findFrameNavChain(candidates, id);
      if (rest) {
        return [node, ...rest];
      }
    }
  }
  return undefined;
}

/**
 * Returns the nav nodes marked by `match`, or `null` when neither `nodes` nor
 * `inherited`, the inherited routes of an inherited match's host, contain the
 * matched route. An open section marks its page unless a route folder gives
 * the section its own node.
 */
export function findFrameNavLocation(
  nodes: readonly FrameNavNode[],
  inherited: readonly FrameNavNode[],
  match: RouteMatch,
): FrameNavMatch | null {
  const findChain = (candidates: readonly FrameNavNode[]) =>
    (match.section === null
      ? undefined
      : findFrameNavChain(candidates, joinRouteId(match.matchedPath, match.section))) ??
    findFrameNavChain(candidates, match.matchedPath);
  if (match.inherited === null) {
    const chain = findChain(nodes);
    return chain ? { chain, params: match.params } : null;
  }
  const host = match.inherited.host.matchedPath;
  const hostChain = host === '' ? [] : findFrameNavChain(nodes, host);
  // Navigation lists inherited routes only below hosts, so a route below any
  // other node has no row to mark.
  const listed = hostChain && (hostChain.length === 0 || isFrameNavHost(hostChain.at(-1)!));
  const chain = listed ? findChain(inherited) : undefined;
  return hostChain && chain ? { chain: [...hostChain, ...chain], params: match.params } : null;
}
