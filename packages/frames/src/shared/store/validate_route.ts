import {
  frameParamPointer,
  isFrameScopeParams,
} from '@noemata/frames-schema/document/frame_definition.ts';
import type { SourceLocatableDocument } from '../document/source_document.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import {
  FrameValidationError,
  RouteLayoutError,
  type DocumentIssue,
} from './frame_store_errors.ts';
import { getLinkPlaceholders } from './link_target.ts';
import { formatDynamicSegment, INHERITED_ROUTE_SEGMENT } from './route_segment.ts';
import {
  inheritedLayers,
  type RouteLayoutConflict,
  type RouteTrie,
  type RouteTrieConflict,
  type RouteTrieNode,
} from './route_trie.ts';

/** A frame node in the trie with the params it is responsible for. */
interface FrameNodeInfo {
  frameDocumentId: string;
  /** Dynamic params introduced between the parent frame node and this one. */
  ownedParams: string[];
  /** Params owned by ancestor frame nodes (for duplicate detection). */
  ancestorParams: string[];
  /** Params bound by host routes that can reach this frame. */
  hostParams: string[];
}

/** A page node in the trie with what it needs to render. */
interface PageNodeInfo {
  pageId: string;
  /**
   * Dynamic segments introduced since the last frame node — segments no frame
   * owns. Pages carry no params, so any such segment is an authoring error.
   */
  introducedParams: string[];
  /** Whether a frame exists at or above this id to borrow a view from. */
  hasViewSource: boolean;
}

/** A built error keyed by the id (frame or page pattern) it belongs to. */
export interface RouteValidationError {
  id: string;
  error: FrameValidationError;
}

/**
 * Cross-route validation over the whole trie. Reports:
 * - structural conflicts ({@link RouteTrieConflict}): differently-named dynamic
 *   siblings, or a frame/page defined twice (flat + index) at one id;
 * - per-frame param/segment agreement: every `{segment}` a frame owns must be
 *   declared in its `scope.params`, and vice versa; no duplicate param names in a
 *   chain;
 * - per-page rules: a page must have a frame to render against
 *   (`page_no_view`), and must not introduce a `{segment}` no ancestor frame
 *   owns (`page_introduces_param`).
 *
 * Returns one {@link FrameValidationError} per offending id and document, so a
 * frame issue and a page issue at the same id surface separately (each with its
 * own source snippet). Documents are loaded only for nodes that need an error,
 * in parallel.
 */
export async function validateRoute(
  trie: RouteTrie,
  loadFrame: (frameDocumentId: string) => Promise<MergedDocument<'frame_definition'>>,
  loadPage: (pageId: string) => Promise<MergedDocument<'page_definition'>>,
): Promise<RouteValidationError[]> {
  const frameIssues = new Map<string, DocumentIssue[]>();
  const pageIssues = new Map<string, DocumentIssue[]>();
  const addFrame = (id: string, issue: DocumentIssue) => push(frameIssues, id, issue);
  const addPage = (id: string, issue: DocumentIssue) => push(pageIssues, id, issue);

  for (const conflict of trie.conflicts) {
    if (isLayoutConflict(conflict) && conflict.document === 'workflows') {
      // Workflow-file conflicts are reported by workflow validation.
      continue;
    }
    if (
      conflict.kind === 'duplicate_page' ||
      ((conflict.kind === 'nested_inherited_route' || isLayoutConflict(conflict)) &&
        conflict.document === 'page')
    ) {
      addPage(conflict.routeId, conflictToIssue(conflict));
    } else {
      addFrame(conflict.routeId, conflictToIssue(conflict));
    }
  }

  const { frames, pages } = collectRouteNodes(trie);

  // Frames are read for their `scope.params`; pages are read only to give an issue
  // its source snippet, so their load waits until the page rules have run.
  const frameDocumentIds = new Set<string>(frames.map((frame) => frame.frameDocumentId));
  for (const id of frameIssues.keys()) {
    frameDocumentIds.add(id);
  }

  const frameDocs = new Map<string, MergedDocument<'frame_definition'>>();
  await Promise.all(
    [...frameDocumentIds].map(async (id) => {
      try {
        frameDocs.set(id, await loadFrame(id));
      } catch {
        // A conflict id with no readable frame — surfaced without a snippet.
      }
    }),
  );

  for (const frame of frames) {
    const document = frameDocs.get(frame.frameDocumentId);
    if (document === undefined) {
      // Load failure already surfaced as a per-frame error by validateAll.
      continue;
    }
    // The whole trie is walked before any per-frame schema validation, so
    // `scope.params` here is whatever the file holds. A malformed value is a
    // schema error reported per frame; reading it would throw out of
    // `validateAll` and take the whole workspace's validation with it.
    const wellFormed = isFrameScopeParams(document.definition.scope?.params);
    // The view definition node holds no param for a malformed value.
    const declared = document.definitionNode.view.params.map((param) => param.name);
    const pointer = (name: string): string =>
      wellFormed ? frameParamPointer(document.definition, name) : '/scope/params';
    const seen = new Set<string>();
    for (const name of declared) {
      if (seen.has(name)) {
        addFrame(frame.frameDocumentId, {
          kind: 'param_duplicate_name',
          message: `Parameter "${name}" is declared twice`,
          pointer: '/scope/params',
        });
      }
      seen.add(name);
    }
    const owned = new Set(frame.ownedParams);
    const ancestors = new Set(frame.ancestorParams);

    for (const name of declared) {
      if (!owned.has(name)) {
        addFrame(frame.frameDocumentId, {
          kind: 'param_not_in_path',
          message: `Parameter "${name}" has no matching ${formatDynamicSegment(name)} segment introduced by this frame`,
          pointer: pointer(name),
        });
      }
    }
    for (const param of owned) {
      if (!declared.includes(param)) {
        addFrame(frame.frameDocumentId, {
          kind: 'segment_not_declared',
          message: `Path segment "${formatDynamicSegment(param)}" is not declared in this frame's scope.params`,
          pointer: '/scope/params',
        });
      }
      if (ancestors.has(param)) {
        addFrame(frame.frameDocumentId, {
          kind: 'param_duplicate_in_chain',
          message: `Parameter "${param}" is already bound by an ancestor frame`,
          pointer: pointer(param),
        });
      }
      if (frame.hostParams.includes(param)) {
        addFrame(frame.frameDocumentId, {
          kind: 'param_shadows_host',
          message: `Parameter "${param}" is already bound by a host route; rename the ${formatDynamicSegment(param)} segment`,
          pointer: pointer(param),
        });
      }
    }
  }

  for (const page of pages) {
    if (!page.hasViewSource) {
      addPage(page.pageId, {
        kind: 'page_no_view',
        message: `Page "${page.pageId}" has no frame in its route chain to render against`,
        pointer: '',
      });
    }
    for (const param of page.introducedParams) {
      addPage(page.pageId, {
        kind: 'page_introduces_param',
        message: `Page "${page.pageId}" introduces route segment ${formatDynamicSegment(param)}, which no ancestor frame declares; pages cannot own params`,
        pointer: '',
      });
    }
  }

  const pageDocs = new Map<string, MergedDocument<'page_definition'>>();
  await Promise.all(
    [...pageIssues.keys()].map(async (id) => {
      try {
        pageDocs.set(id, await loadPage(id));
      } catch {
        // An offending page with no readable document — surfaced without a snippet.
      }
    }),
  );

  const errors: RouteValidationError[] = [];
  collectErrors(frameIssues, frameDocs, errors);
  collectErrors(pageIssues, pageDocs, errors);
  return errors;
}

function push(map: Map<string, DocumentIssue[]>, id: string, issue: DocumentIssue) {
  const existing = map.get(id);
  if (existing) {
    existing.push(issue);
  } else {
    map.set(id, [issue]);
  }
}

function collectErrors(
  issuesById: Map<string, DocumentIssue[]>,
  documents: Map<string, SourceLocatableDocument>,
  out: RouteValidationError[],
): void {
  for (const [id, issues] of issuesById) {
    const document = documents.get(id);
    if (document === undefined) {
      // A conflict can name an id without a readable document; skip building a
      // snippet-bearing error rather than fabricating one.
      continue;
    }
    out.push({ id, error: new FrameValidationError(id, document, issues) });
  }
}

/** Collects frame and page nodes with their route and host params. */
function collectRouteNodes(trie: RouteTrie): { frames: FrameNodeInfo[]; pages: PageNodeInfo[] } {
  const frames: FrameNodeInfo[] = [];
  const pages: PageNodeInfo[] = [];
  /**
   * Walks `owner` and the trie below it. `union` holds the nodes that serve the
   * same path: `[owner]` for an ordinary route, and for a `+` layer the nodes
   * of the shallower layers of the same host, whose frames count as ancestors.
   * Only `owner`'s own files are reported.
   */
  const walk = (
    owner: RouteTrieNode,
    union: RouteTrieNode[],
    hostParams: string[],
    segments: string[],
    pendingDynamic: string[],
    ancestorParams: string[],
    frameSeen: boolean,
  ): void => {
    let nextAncestors = ancestorParams;
    let pending = pendingDynamic;
    let seen = frameSeen;
    const id = segments.join('/');
    if (owner.framePath !== undefined) {
      frames.push({ frameDocumentId: id, ownedParams: pending, ancestorParams, hostParams });
    }
    if (union.some((node) => node.framePath !== undefined)) {
      nextAncestors = [...ancestorParams, ...pending];
      pending = [];
      seen = true;
    }
    if (owner.pagePath !== undefined) {
      pages.push({ pageId: id, introducedParams: pending, hasViewSource: seen });
    }
    if (owner.layer !== undefined) {
      // A page in a layer borrows its host's frame when no layer frame sits
      // above it. Every route is a host of the root layer.
      walk(
        owner.layer,
        inheritedLayers(trie, segments).map((layer) => layer.node),
        [...getLinkPlaceholders(id), ...subtreeParams(owner)],
        [...segments, INHERITED_ROUTE_SEGMENT],
        [],
        [],
        seen || segments.length === 0,
      );
    }
    for (const [key, child] of owner.children) {
      const next = union.flatMap((node) => {
        const match = node.children.get(key);
        return match === undefined ? [] : [match];
      });
      walk(child, next, hostParams, [...segments, key], pending, nextAncestors, seen);
    }
    const dynamic = owner.dynamic;
    if (dynamic !== undefined) {
      const next = union.flatMap((node) =>
        node.dynamic?.paramName === dynamic.paramName ? [node.dynamic.node] : [],
      );
      walk(
        dynamic.node,
        next,
        hostParams,
        [...segments, formatDynamicSegment(dynamic.paramName)],
        [...pending, dynamic.paramName],
        nextAncestors,
        seen,
      );
    }
  };
  walk(trie.root, [trie.root], [], [], [], [], false);
  return { frames, pages };
}

/** Returns dynamic params below `node`, excluding inherited-route layers. */
function subtreeParams(node: RouteTrieNode): string[] {
  const params = new Set<string>();
  const visit = (current: RouteTrieNode): void => {
    for (const child of current.children.values()) {
      visit(child);
    }
    if (current.dynamic !== undefined) {
      params.add(current.dynamic.paramName);
      visit(current.dynamic.node);
    }
  };
  visit(node);
  return [...params];
}

/** Checks whether `conflict` describes a flat-file layout conflict. */
export function isLayoutConflict(conflict: RouteTrieConflict): conflict is RouteLayoutConflict {
  return conflict.kind === 'dynamic_segment_file' || conflict.kind === 'flat_instance_file';
}

/** Converts a layout conflict to a validation issue. */
export function layoutIssue(conflict: RouteLayoutConflict): DocumentIssue {
  return {
    kind:
      conflict.kind === 'dynamic_segment_file'
        ? 'route_dynamic_segment_file'
        : 'route_flat_instance_file',
    message: RouteLayoutError.describe(conflict),
    pointer: '',
  };
}

function conflictToIssue(conflict: RouteTrieConflict): DocumentIssue {
  if (isLayoutConflict(conflict)) {
    return layoutIssue(conflict);
  }
  if (conflict.kind === 'ambiguous_dynamic') {
    return {
      kind: 'route_ambiguous_dynamic',
      message: `Ambiguous dynamic segments under one parent: ${formatDynamicSegment(conflict.existing)} and ${formatDynamicSegment(conflict.incoming)}`,
      pointer: '',
    };
  }
  if (conflict.kind === 'nested_inherited_route') {
    return {
      kind: 'route_nested_inherited',
      message: `"${conflict.path}" is inside a nested inherited-route directory; inherited-route directories cannot nest`,
      pointer: '',
    };
  }
  if (conflict.kind === 'duplicate_page') {
    return {
      kind: 'route_duplicate_page',
      message: `Page "${conflict.routeId}" is defined twice (flat and index forms): ${conflict.paths.join(', ')}`,
      pointer: '',
    };
  }
  return {
    kind: 'route_duplicate_frame',
    message: `Frame "${conflict.routeId}" is defined twice (flat and index forms): ${conflict.paths.join(', ')}`,
    pointer: '',
  };
}
