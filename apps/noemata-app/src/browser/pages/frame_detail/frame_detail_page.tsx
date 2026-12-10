import { Box, Spinner, Text } from '@chakra-ui/react';
import { useLoaderData, useLocation, useParams, useSearch } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { LuCircleX } from 'react-icons/lu';
import { NOTEBOOK_PATH_KEY } from '@noemata/frames/shared/blocks/nodes/blocks/md/use_notebook_cell_scope.ts';
import { FrameNotFoundError } from '@noemata/frames/shared/store/frame_store_errors.ts';
import { FileNotFoundError } from '@noemata/cwd/file_system';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import { normalizePageContent } from '@noemata/frames/shared/document/page_definition.ts';
import { pageOf } from '@noemata/frames/shared/document/route_document.ts';
import type { NodeSourceLocation } from '@noemata/frames/shared/blocks/runtime/node_source_location.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { BUILTIN_DEFAULT_TIMERANGE } from '@noemata/frames/shared/blocks/nodes/seed_timerange.ts';
import type { ExprTimerangeInput } from '@noemata/frames-schema/blocks/nodes/expressions/timerange/timerange_schema.ts';
import type { FrameTitleRenderer } from '@noemata/frames/shared/document/render_frame_title.ts';
import { Banner } from '../../components/banner/banner.tsx';
import { TopBarScope } from '../../components/chrome/top_bar/top_bar_scope.tsx';
import { TopBarInspect } from '../../components/chrome/top_bar/top_bar_inspect.tsx';
import { TopBarDebug } from '../../components/chrome/top_bar/top_bar_debug.tsx';
import { CurrentViewScope } from '../../components/current_view/current_view_scope.tsx';
import { CurrentFrameScope } from '../../components/current_view/current_frame_scope.tsx';
import { useSetRouteTimerangeDefault } from '../../components/current_view/use_route_timerange.ts';
import type { AgentView } from '../../components/current_view/current_view_context.ts';
import { buildAgentViewFile } from '../../components/current_view/agent_view_file.ts';
import { useFileEditorContext } from '../../components/editor_panel/use_file_editor_context.ts';
import { useRequestDebugTarget } from '../../components/debug_panel/debug_navigation.ts';
import { useSidePanelContext } from '../../components/side_panel/use_side_panel_context.ts';
import { usePageRenderHost } from '../../workspace/use_page_render_host.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import { PRIMARY_RUNTIME_ID } from '../../components/runtime_registry/runtime_registry_context.ts';
import { InspectModeProvider } from '../../components/elements/inspectable/inspect_mode_provider.tsx';
import { DocumentSurfaceContext } from '../../components/elements/document_surface_context.tsx';
import { copyScreenshotToClipboard } from './copy_screenshot_to_clipboard.ts';
import { copySourceToClipboard } from './copy_source_to_clipboard.ts';
import { FrameAncestorBreadcrumbs } from './frame_ancestor_breadcrumbs.tsx';
import { FrameBlockRenderer } from './frame_block_renderer.tsx';
import { markdownRenderRoot, pageRenderRoot, useRenderRoot } from './render_root.ts';
import { useInspectCommand } from './inspect/use_inspect_command.tsx';
import { useInspectMode } from './inspect/use_inspect_mode.ts';
import { useAddBlocksToChat } from './use_add_blocks_to_chat.ts';
import { FrameHomePage } from './frame_home_page.tsx';
import { ambientParams, buildFrameHref, useAmbientSearch } from './frame_url.ts';
import { useRecentFrames } from './use_recent_frames.ts';
import { useRouteRenderExtend } from './use_route_render_extend.ts';
import { INDEX_FRAME_ID, useFrameView, type FrameViewState } from './use_frame_view.ts';

/** Stable empty params reference for renders before the view resolves. */
const EMPTY_PARAMS: Record<string, string> = {};

/**
 * Returns the route's `settings.default_timerange`, or the built-in range when
 * its frame chain declares none. Returns `null` for the home page and Markdown
 * pages outside a frame, and `undefined` while the route resolves.
 */
function routeTimerangeDefaultOf(state: FrameViewState): ExprTimerangeInput | null | undefined {
  if (state.status !== 'ready') {
    return undefined;
  }
  if (state.type === 'home' || state.view === null) {
    return null;
  }
  return state.view.page.settings.default_timerange ?? BUILTIN_DEFAULT_TIMERANGE;
}

/** Project the resolved route state onto the agent-facing {@link AgentView}. */
function toCurrentView(
  state: FrameViewState,
  searchParams: Record<string, string>,
  workspaceAbsolutePath: string | null,
  titles: FrameTitleRenderer,
): AgentView | null {
  if (state.status !== 'ready' || state.type === 'home') {
    return null;
  }
  const { from, to } = ambientParams(searchParams, routeTimerangeDefaultOf(state) ?? null);
  const timerange = from !== undefined && to !== undefined ? { from, to } : null;
  const view = state.view;

  const file = buildAgentViewFile({
    workspacePath: state.file.path,
    workspaceAbsolutePath,
  });

  // A bare Markdown file has no frame: report its path with `frame: null`.
  if (!view) {
    return {
      title: state.routePath.split('/').pop() ?? state.routePath,
      path: state.routePath,
      frame: null,
      file,
      open_notebook: null,
      context: { timerange },
      meta: [],
    };
  }

  // The route the reader is on, which under a section is that section rather
  // than the page hosting it.
  const leaf = state.type === 'frame' ? state.leaf : null;
  const titleParams = { ...searchParams, ...view.page.params };
  const title =
    titles.render(leaf?.title ?? view.title, titleParams).trim() ||
    (leaf?.frameId ?? view.page.route.frameId);
  return {
    title,
    path: state.routePath,
    frame: {
      route: leaf?.routeId ?? view.page.route.routeId,
      frame_id: leaf?.frameId ?? view.page.route.frameId,
      params: view.page.params,
    },
    file,
    open_notebook: null,
    context: { timerange },
    meta: [],
  };
}

export function FrameDetailPage() {
  const { _splat: decodedSplat } = useParams({ strict: false });
  const { pathname } = useLocation();
  const searchParams = useSearch({ strict: false }) as Record<string, string>;
  const { frameStore, frameTitles } = useWorkspaceContext();

  // TanStack decodes the whole splat before we see it (`%2F` → `/`), which
  // destroys the segment boundaries of a param value that itself contains a
  // slash (an operation named `GET /api/products`). The un-decoded pathname
  // still has them, so the raw splat is re-derived from it; the frame store
  // owns the single per-segment decode (`splitFrameId`).
  const splat = useMemo(() => {
    const marker = '/@frames/';
    const at = pathname.indexOf(marker);
    return at === -1 ? (decodedSplat ?? '') : pathname.slice(at + marker.length);
  }, [pathname, decodedSplat]);

  // The workspace's on-disk location (when disk-backed), used to give the agent
  // panel an absolute path for the file behind the view.
  const { working_directory: workingDirectory } = useLoaderData({ from: '/index' });
  const workspaceAbsolutePath = workingDirectory?.absolute_path ?? null;

  // The frames root (`/@frames`) carries an empty splat; it resolves the home
  // frame (`@frames/index.frame.json`). Any other splat is a frame route path.
  const isRoot = !splat;
  const routePath = isRoot ? INDEX_FRAME_ID : splat;

  const state = useFrameView(frameStore, routePath, isRoot, searchParams);

  // Keep the resolved route default available to links while the route renders.
  // During navigation, retain the previous default until the next route resolves.
  const setRouteTimerangeDefault = useSetRouteTimerangeDefault();
  useEffect(() => {
    const defaultTimerange = routeTimerangeDefaultOf(state);
    if (defaultTimerange !== undefined) {
      setRouteTimerangeDefault(defaultTimerange);
    }
  }, [state, setRouteTimerangeDefault]);
  useEffect(() => () => setRouteTimerangeDefault(null), [setRouteTimerangeDefault]);
  const ambient = useAmbientSearch();

  // Track every successfully resolved frame as recently opened, so the
  // home page can offer quick re-entry. Keyed on the resolved view, so it fires
  // once per instance (a timerange change re-resolves the same view and the
  // record is idempotent — it just refreshes the timestamp).
  const { record: recordRecentFrameInstance } = useRecentFrames();
  useEffect(() => {
    if (state.status !== 'ready' || state.type !== 'frame') {
      return;
    }
    const { frameId, title: rawTitle } = state.leaf;
    const params = state.view.page.params;
    const title = frameTitles.render(rawTitle, { ...searchParams, ...params }).trim() || frameId;
    recordRecentFrameInstance({ frameId: frameId, title });
  }, [state, searchParams, recordRecentFrameInstance, frameTitles]);

  // Current page context sent with each agent prompt.
  // Registered via `CurrentViewScope` (below) so a nested frame can register a
  // deeper, more specific view. Memoized so it only changes when the view does.
  const currentView = useMemo<AgentView | null>(
    () => toCurrentView(state, searchParams, workspaceAbsolutePath, frameTitles),
    [state, searchParams, workspaceAbsolutePath, frameTitles],
  );

  // The session's host is the frame resolver of every render surface.
  const frameResolver = usePageRenderHost();

  // Inspect mode: a top-bar toggle (rendered below, in the dashboard branch) lets
  // the user hover blocks to highlight and click to inspect. State is page-local —
  // passed as a prop to the toggle (which renders in the chrome subtree) and via
  // `InspectModeProvider` to the renderer subtree, where inspectable blocks live.
  // ⌘I toggles it, scoped to the dashboard (where inspect mode actually renders).
  // Both rendered content types host inspect: a frame's blocks, and a `.md`
  // route's cells (which reduce to ordinary blocks, panel boundary included).
  const inspectable =
    state.status === 'ready' && (state.type === 'frame' || state.type === 'markdown');
  const inspect = useInspectMode();
  useInspectCommand({ toggle: inspect.toggle, enabled: inspectable });

  // Whether the frame's queries are loading/refetching, surfaced by the renderer
  // subtree (below) and shown as a passive spinner in the top bar.
  const [queriesLoading, setQueriesLoading] = useState(false);

  // The inspect overlay's "open in editor" action: the page owns the editor's
  // `openFile`, so it builds the handler the renderer subtree invokes with each
  // block's resolved source location. The block carries its own file `path`
  // (it may live in an embedded frame or a `*.templates.json`); the displayed
  // frame's path is only the fallback when no location resolved.
  const { openFile } = useFileEditorContext();
  const inspectFilePath =
    state.status === 'ready' && state.type === 'frame' ? state.file.path : undefined;
  const openBlockInEditor = useCallback(
    (location?: NodeSourceLocation) => {
      const path = location?.path ?? inspectFilePath;
      if (path) {
        openFile(path, location?.line !== undefined ? { line: location.line } : undefined);
      }
    },
    [openFile, inspectFilePath],
  );

  const addBlocksToChat = useAddBlocksToChat();

  // The inspect menu's "Debug" action: open the debug panel and reveal the
  // block's inspectable detail (the panel consumes the request once mounted).
  const { debug } = useSidePanelContext();
  const requestDebugTarget = useRequestDebugTarget();
  const openBlockInDebug = useCallback(
    (nodeId: string) => {
      requestDebugTarget(nodeId);
      debug.open();
    },
    [debug, requestDebugTarget],
  );

  // Only the *frame params* (path + declared query) define which frame the
  // root `@block/frame` renders. Other query params are url_state view state
  // (tab, timerange, …) owned by `@expr/url_state` bindings in the tree, so
  // they must not feed the root block — otherwise a tab change rebuilds it.
  // Key the memo on the serialized params so re-resolutions that leave them
  // unchanged keep a stable block identity (the engine reconciles in place).
  const frameParams =
    state.status === 'ready' && state.type === 'frame' ? state.view.page.params : EMPTY_PARAMS;
  // Deterministic (key-sorted) serialization, so the memo only refires when the
  // param values actually change — not on every re-resolution's fresh object.
  const frameParamsKey = stringify(frameParams);
  // `@block/frame` takes a *route* id (`services/{ServiceName}`) plus decoded
  // params and derives the frame id itself, so it must never be handed
  // `routePath`: that is the already-encoded URL splat, and re-encoding it turns
  // a `%2F` inside a segment into `%252F` — the store then decodes once and
  // binds the still-encoded value as the route param. `null` until the route
  // resolves (the block only renders in the `ready` branch below).
  const frameView = state.status === 'ready' && state.type === 'frame' ? state.view : null;
  const routeId = frameView?.page.route.routeId ?? null;
  const framePage = frameView === null ? undefined : pageOf(frameView.page.document);
  const pageRoot = useRenderRoot(frameView === null ? null : pageRenderRoot(frameView.page, false));

  // What the render publishes about the route. The section is stale-first, like
  // the root block: the outgoing one stays on screen while the next route
  // resolves. The route leads instead — until this path resolves, the path
  // the router holds is what the reader clicked, so a tab strip marks there and
  // not ~400ms later.
  const frameState = state.status === 'ready' && state.type === 'frame' ? state : null;
  const renderExtend = useRouteRenderExtend({
    section: frameState?.section ?? null,
    // The section on screen, which at a page's own URL is the one
    // `routes.default` named — distinct from the leaf the chrome names, which
    // stays the page there.
    frameId:
      frameState !== null && frameState.routePath === routePath
        ? (frameState.section?.frameId ?? frameState.view.page.route.frameId)
        : routePath,
  });

  const rootBlock = useMemo(() => {
    // The route's page is what renders; `@block/frame` binds it to the frame,
    // seeding params, filters and the URL-synced timerange its route's
    // `settings.default_timerange` resolves to, so the host wires none of that.
    if (routeId === null) {
      return null;
    }
    const params = JSON.parse(frameParamsKey) as Record<string, string>;
    return block('@block/frame', {
      route: routeId,
      params,
      block: normalizePageContent(framePage),
    });
  }, [routeId, frameParamsKey, framePage]);

  // A `.md` file renders as a single `@block/md` (which splits its prose and
  // ```block cells), wrapped in `@block/frame` so its cells bind to the nearest
  // frame's view/scope. With no frame in the file's chain it renders bare —
  // prose works, but cells have no query binding.
  const markdown = state.status === 'ready' && state.type === 'markdown' ? state : null;
  const fileText = markdown ? markdown.file.contents : '';
  const fileFrameId = markdown?.view?.page.route.frameId ?? null;
  // The nearest frame's *route* id, for the same reason as `routeId` above.
  const fileRouteId = markdown?.view?.page.route.routeId ?? null;
  const fileParamsKey = stringify(markdown?.view?.page.params ?? EMPTY_PARAMS);
  const filePath = markdown ? markdown.file.path : null;
  // A Markdown file renders over the nearest frame on its chain, so the
  // outermost `@block/frame` would name that frame's page.
  const fileRoot = useRenderRoot(
    filePath === null ? null : markdownRenderRoot(markdown?.view?.page ?? null, filePath),
  );
  const fileRootBlock = useMemo(() => {
    const cells = block('@block/md', fileText);
    // Cells use this path to resolve relative references and load notebook templates.
    const body = block('@block/box', {
      block:
        filePath === null
          ? cells
          : block('@block/context', {
              extend: { [NOTEBOOK_PATH_KEY]: expr('@expr/literal', filePath) },
              block: cells,
            }),
    });
    if (fileRouteId === null) {
      return body;
    }
    const params = JSON.parse(fileParamsKey) as Record<string, string>;
    return block('@block/frame', { route: fileRouteId, params, block: body });
  }, [fileText, filePath, fileRouteId, fileParamsKey]);

  if (state.status === 'ready' && state.type === 'home') {
    return <FrameHomePage />;
  }

  if (state.status === 'ready' && state.type === 'markdown') {
    // Standalone Markdown is centered horizontally within its max-width column,
    // and is a document surface: prose reads at the larger scale and its blocks
    // size to their content instead of reserving a slot's footprint.
    //
    // Inspect targets the file's cells — prose has no block boundary to shield.
    // Only "copy screenshot" is hosted: it reads pixels off the boundary's
    // wrapper, where the rest resolve a block back to the file that authored it,
    // and a cell is authored in neither document the frame runtime carries.
    const content = (
      <>
        <TopBarInspect active={inspect.active} onToggle={inspect.toggle} />
        <InspectModeProvider
          active={inspect.active}
          onCopyScreenshot={copyScreenshotToClipboard}
          onDeactivate={inspect.deactivate}
        >
          <DocumentSurfaceContext.Provider value={true}>
            <Box paddingInline="2xl" paddingBlock="2xl" maxWidth="4xl" marginInline="auto">
              {/* `fileRoot` is non-null for a Markdown route; the guard only satisfies its type. */}
              {fileRoot && (
                <FrameBlockRenderer
                  block={fileRootBlock}
                  frameResolver={frameResolver}
                  root={fileRoot}
                  frameId={fileFrameId}
                  framePath={state.routePath}
                  runtimeId={PRIMARY_RUNTIME_ID}
                  fallback={<CenteredSpinner />}
                />
              )}
            </Box>
          </DocumentSurfaceContext.Provider>
        </InspectModeProvider>
      </>
    );

    // The leaf crumb is the file's location relative to the nearest frame —
    // `notes.md`, or `docs/notes.md` when nested below it. With no surrounding
    // frame it's the path relative to `@frames` (the whole route path).
    const relPath =
      state.view && state.routePath.startsWith(`${state.view.page.route.frameId}/`)
        ? state.routePath.slice(state.view.page.route.frameId.length + 1)
        : state.routePath;
    const fileCrumb = <TopBarScope label={relPath}>{content}</TopBarScope>;

    // The frame's own breadcrumbs exclude its leaf, so wrap the nearest frame
    // itself around the file crumb (and its ancestors around that) — the trail
    // reads root → … → nearest frame → file.
    return (
      <CurrentViewScope view={currentView}>
        {state.view ? (
          <FrameAncestorBreadcrumbs breadcrumbs={state.view.breadcrumbs}>
            <TopBarScope
              label={frameTitles.render(state.view.title, state.view.page.params)}
              // Linked only when that route renders — a file's nearest frame
              // may be a pure view source, which would open a blank page.
              href={
                pageOf(state.view.page.document) === undefined
                  ? undefined
                  : buildFrameHref(state.view.page.route.frameId, ambient)
              }
            >
              {fileCrumb}
            </TopBarScope>
          </FrameAncestorBreadcrumbs>
        ) : (
          fileCrumb
        )}
      </CurrentViewScope>
    );
  }

  if (state.status === 'error') {
    // A `.md` route surfaces a `FileNotFoundError`; a frame/page route a
    // `FrameNotFoundError`. Both are "nothing here", presented the same way.
    const notFound = FrameNotFoundError.is(state.error) || FileNotFoundError.is(state.error);
    return (
      <TopBarScope label={notFound ? 'Not found' : 'Error'}>
        <Box padding="xl">
          <Banner tone="error" icon={<LuCircleX />} title={notFound ? 'Not found' : 'Error'}>
            <Text wordBreak="break-word">
              {notFound ? `Nothing found at "${routePath}".` : state.error.message}
            </Text>
          </Banner>
        </Box>
      </TopBarScope>
    );
  }

  if (state.status === 'loading') {
    return (
      <TopBarScope label="Loading…">
        <CenteredSpinner />
      </TopBarScope>
    );
  }

  const { view, leaf } = state;
  const titleParams = { ...searchParams, ...view.page.params };
  const frameTitle = frameTitles.render(leaf.title, titleParams);
  return (
    <CurrentViewScope view={currentView}>
      <FrameAncestorBreadcrumbs breadcrumbs={state.breadcrumbs}>
        <TopBarScope label={frameTitle} href={buildFrameHref(leaf.frameId, searchParams)}>
          <CurrentFrameScope frameId={leaf.frameId} routeId={leaf.routeId} title={frameTitle} />
          <TopBarInspect active={inspect.active} onToggle={inspect.toggle} />
          <TopBarDebug loading={queriesLoading} />
          <InspectModeProvider
            active={inspect.active}
            onOpenInEditor={openBlockInEditor}
            onOpenInDebug={openBlockInDebug}
            onCopyScreenshot={copyScreenshotToClipboard}
            onCopySource={copySourceToClipboard}
            onAddToChat={addBlocksToChat}
            onDeactivate={inspect.deactivate}
          >
            <>
              {/*
                No remount on frame-HMR: `@block/frame` subscribes to the
                resolver's revision signal and re-resolves itself in place when
                this frame's definition (or a dependency) changes, so the engine
                reconciles the edited tree without tearing it down. Navigation
                and param/timerange changes already reconciled in place; an edit
                now joins them.

                `rootBlock` and `pageRoot` are non-null here (this branch is the
                resolved frame, so `routeId` is bound); the guard only satisfies
                their types.
              */}
              {rootBlock && pageRoot && (
                <FrameBlockRenderer
                  block={rootBlock}
                  extend={renderExtend}
                  frameResolver={frameResolver}
                  root={pageRoot}
                  frameId={view.page.route.frameId}
                  framePath={view.page.document.path}
                  runtimeId={PRIMARY_RUNTIME_ID}
                  onLoadingChange={setQueriesLoading}
                  fallback={<CenteredSpinner />}
                />
              )}
            </>
          </InspectModeProvider>
        </TopBarScope>
      </FrameAncestorBreadcrumbs>
    </CurrentViewScope>
  );
}

function CenteredSpinner() {
  return (
    <Box display="flex" alignItems="center" justifyContent="center" minHeight="200px">
      <Spinner size="lg" color="fg.subtle" />
    </Box>
  );
}
