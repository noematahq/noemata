import { useEffect, useMemo, useState } from 'react';
import { map } from 'rxjs';
import type { IconSource } from '@noemata/frames-store/icon_source.ts';
import type {
  FrameNavHost,
  FrameNavMatch,
  FrameNavNode,
} from '@noemata/frames/shared/store/frame_nav_tree.ts';
import {
  findFrameNavLocation,
  isFrameNavHost,
  presentFrameNavTree,
  withInheritedNavRoutes,
} from '@noemata/frames/shared/store/frame_nav_tree.ts';
import type { NavigableEntry } from '@noemata/frames/shared/store/frame_store_types.ts';
import { FRAMES_DIR } from '@noemata/frames-store/get_frame_paths.ts';
import { useInstalledPacks } from '../../../workspace/use_installed_packs.ts';
import { useWorkspaceContext } from '../../../workspace/use_workspace_context.ts';

export interface FrameNavTree {
  /**
   * The top-level rows in display order: frames and navigable routes,
   * including frames without pages, and the root's inherited routes.
   */
  nodes: readonly FrameNavNode[];
  /**
   * The rows below `node` with `params` bound. A frame's rows include its
   * inherited routes, sorted with its own children.
   */
  childrenOf(node: FrameNavNode, params: Record<string, string>): readonly FrameNavNode[];
  /**
   * Where the user is in the frame hierarchy and the inherited routes of the
   * open route's host, or `null` when neither lists the open route.
   */
  location: FrameNavMatch | null;
  /**
   * Authored title of a node's page, else the title of the integration whose
   * pack is installed at the node's folder, or `undefined` when neither exists.
   */
  titleOf(node: FrameNavNode): string | undefined;
  /** Authored `icon` of a node's page, else its pack's icon, or `undefined` when neither exists. */
  iconOf(node: FrameNavNode): IconSource | undefined;
  /** Whether the node has a page of its own to open. */
  isNavigable(node: FrameNavNode): boolean;
  /** No listing has arrived yet — the tree is not known to be empty. */
  loading: boolean;
}

/**
 * The navigable frame hierarchy for the rail: the store's route shape joined
 * with the catalog's listing.
 *
 * The catalog supplies titles and identifies navigable pages, including
 * parameterized patterns. A frame without a page is not a destination. The
 * route trie supplies routed files, which have no catalog entry. The tree omits
 * sections because each page links to its sections. A section appears as a row
 * when a route folder with the same name contains further routes.
 *
 * The inherited routes of a host come apart from the tree, because they
 * depend on the host's concrete instance: a static route can hold a layer
 * that its dynamic sibling does not.
 *
 * `routePath` is matched in the same render that receives it, so the rail
 * never shows a state with no open route between two routes. It is matched
 * again when the frame tree reloads.
 *
 * Nothing is fetched until this hook mounts, which happens only while the rail
 * is open — so a user who never opens it pays nothing. Both sides are then shared
 * caches — `getNavTree()` is memoized per frame-tree emission and the listing
 * is the one the frames home page already builds — so opening the rail costs no
 * DB lookups and no extra document reads, and both follow frame-tree reloads.
 */
export function useFrameNavTree(routePath: string | null): FrameNavTree {
  const { frameStore, frameCatalog } = useWorkspaceContext();
  const [nodes, setNodes] = useState<FrameNavNode[] | null>(null);
  const [entries, setEntries] = useState<NavigableEntry[] | null>(null);
  const packs = useInstalledPacks();

  useEffect(() => {
    const subscription = frameStore.frameTree$
      .pipe(map(() => frameStore.getNavTree()))
      .subscribe(setNodes);
    return () => subscription.unsubscribe();
  }, [frameStore]);

  useEffect(() => {
    const subscription = frameCatalog.navigable$.subscribe(setEntries);
    return () => subscription.unsubscribe();
  }, [frameCatalog]);

  const tree = useMemo(() => {
    const listing = new Map((entries ?? []).map((entry) => [entry.id, entry]));
    const packOf = (node: FrameNavNode) => packs?.get(`${FRAMES_DIR}/${node.sourceId}`);
    const titleOf = (node: FrameNavNode) =>
      listing.get(node.sourceId)?.title ?? packOf(node)?.title ?? undefined;
    const iconOf = (node: FrameNavNode) =>
      listing.get(node.sourceId)?.icon ?? packOf(node)?.icon ?? undefined;
    // A routed file has no definition to list, so the trie is the only witness.
    const isNavigable = (node: FrameNavNode) => node.kind === 'file' || listing.has(node.sourceId);
    const presentation = {
      isNavigable,
      labelOf: (node: FrameNavNode) => titleOf(node) ?? node.segment,
    };
    // Wait for both the route shape and listing before presenting the tree.
    const ready = entries !== null && nodes !== null;
    // Hosts with the same route and layers share route arrays. Cache presented
    // routes and merged rows by those arrays so the row lists stay stable per tree.
    const presented = new Map<
      FrameNavNode[],
      { routes: FrameNavNode[]; rows: Map<readonly FrameNavNode[], readonly FrameNavNode[]> }
    >();
    const presentedOf = (host: FrameNavHost) => {
      const routes = ready ? frameStore.getInheritedNavRoutes(host) : null;
      if (routes === null) {
        return null;
      }
      let result = presented.get(routes);
      if (result === undefined) {
        result = { routes: presentFrameNavTree(routes, presentation), rows: new Map() };
        presented.set(routes, result);
      }
      return result;
    };
    const inheritedOf = (host: FrameNavHost) => presentedOf(host)?.routes ?? [];
    const rowsOf = (host: FrameNavHost, children: readonly FrameNavNode[]) => {
      const inherited = presentedOf(host);
      if (inherited === null) {
        return children;
      }
      let rows = inherited.rows.get(children);
      if (rows === undefined) {
        rows = withInheritedNavRoutes(children, inherited.routes, presentation.labelOf);
        inherited.rows.set(children, rows);
      }
      return rows;
    };
    const own = ready ? presentFrameNavTree(nodes, presentation) : [];
    return {
      own,
      nodes: rowsOf({ matchedPath: '', params: {} }, own),
      inheritedOf,
      childrenOf: (node: FrameNavNode, params: Record<string, string>) =>
        isFrameNavHost(node)
          ? rowsOf({ matchedPath: node.id, params }, node.children)
          : node.children,
      titleOf,
      iconOf,
      isNavigable,
      loading: !ready,
    };
  }, [frameStore, nodes, entries, packs]);

  const match = useMemo(
    () => (nodes === null || routePath === null ? null : frameStore.matchRoutePath(routePath)),
    [frameStore, nodes, routePath],
  );

  const location = useMemo(
    () =>
      match === null || tree.loading
        ? null
        : findFrameNavLocation(
            tree.own,
            match.inherited === null ? [] : tree.inheritedOf(match.inherited.host),
            match,
          ),
    [tree, match],
  );

  return {
    nodes: tree.nodes,
    childrenOf: tree.childrenOf,
    location,
    titleOf: tree.titleOf,
    iconOf: tree.iconOf,
    isNavigable: tree.isNavigable,
    loading: tree.loading,
  };
}
