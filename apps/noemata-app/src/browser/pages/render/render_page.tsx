import { Box, Text } from '@chakra-ui/react';
import { useLoaderData, useLocation, useParams, useSearch } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { withHash, type File } from '@noemata/cwd/file_system';
import { type Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { block } from '@noemata/frames-schema/blocks/block.ts';
import { normalizePageContent } from '@noemata/frames/shared/document/page_definition.ts';
import { pageOf } from '@noemata/frames/shared/document/route_document.ts';
import { stringify } from '@noemata/std/stringify.ts';
import { pageRenderRoot, useRenderRoot } from '../frame_detail/render_root.ts';
import { AppProviders } from '../../components/chrome/chrome.tsx';
import { DrawerBoundaryContext } from '../../components/elements/drawer/drawer_boundary_context.tsx';
import { PRIMARY_RUNTIME_ID } from '../../components/runtime_registry/runtime_registry_context.ts';
import { usePageRenderHost } from '../../workspace/use_page_render_host.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import type { WorkspaceInjection } from '../../workspace/workspace_types.ts';
import { FrameBlockRenderer } from '../frame_detail/frame_block_renderer.tsx';
import { useRouteRenderExtend } from '../frame_detail/use_route_render_extend.ts';
import { INDEX_FRAME_ID, useFrameView } from '../frame_detail/use_frame_view.ts';
import { RENDER_STATE_ATTRIBUTE, type RenderState } from '../../../shared/render/render_state.ts';
import { ScreenshotBanner } from '../../components/logo/screenshot_banner.tsx';
import { decodePageOverride, type PageOverride } from './page_override.ts';
import { installPageOverrideSetter, readInjectedPageOverride } from './page_override_bridge.ts';

const NO_FILES: readonly File[] = [];
const NO_OVERLAYS: ReadonlyMap<string, string> = new Map();

/** Stable empty params reference for renders before the view resolves. */
const EMPTY_PARAMS: Record<string, string> = {};

/**
 * The chrome-less render surface: one frame, laid out exactly as the app lays
 * it out, with no nav bar, top bar, side panel or inspect affordances.
 *
 * It exists for capture rather than for browsing — `noemata screenshot` drives
 * it — so it publishes its progress on {@link RENDER_STATE_ATTRIBUTE}, renders
 * no control a screenshot should not contain, and closes with the Noemata
 * banner. The driver emulates a viewport the banner's height taller than the
 * frame's, so the strip lands below the frame rather than over it.
 *
 * The driver sends a page override file (see `RenderPageOverride`). The render
 * workspace applies that file before the frame store resolves the route,
 * sections, and templates. This matches `noemata run --page`.
 */
export function RenderPage() {
  const bootstrap = useLoaderData({ from: '/render/@frames/$' });

  // CDP injects the initial value before the app mounts. A kept browser uses
  // the setter to replace it without navigation. Page overrides do not come
  // from the URL, which could let another site render a chosen page with the
  // user's data access.
  const override = useInjectedPageOverride();
  const injection = useWorkspaceInjection(override);

  return (
    <AppProviders bootstrap={bootstrap} injection={injection}>
      {/* A replacement starts with an unresolved route. The route reports
          `pending` until the render settles. */}
      <RenderSurface
        key={override.generation}
        overridden={override.value.status === 'present'}
        overrideError={override.value.status === 'error' ? override.value.message : null}
      />
    </AppProviders>
  );
}

function RenderSurface({
  overridden,
  overrideError,
}: {
  /** Whether a page override replaces the route's page, so the render shows no workspace page. */
  overridden: boolean;
  overrideError: string | null;
}) {
  const { _splat: decodedSplat } = useParams({ strict: false });
  const { pathname } = useLocation();
  const searchParams = useSearch({ strict: false }) as Record<string, string>;
  // The route, page, sections, and templates all resolve through the store.
  const { frameStore } = useWorkspaceContext();

  // The raw splat, for the same reason as the frame detail route: TanStack
  // decodes `%2F` before we see it, destroying the segment boundaries of a
  // param value that itself contains a slash.
  const splat = useMemo(() => {
    const marker = '/@frames/';
    const at = pathname.indexOf(marker);
    return at === -1 ? (decodedSplat ?? '') : pathname.slice(at + marker.length);
  }, [pathname, decodedSplat]);

  const isRoot = !splat;
  const routePath = isRoot ? INDEX_FRAME_ID : splat;
  const state = useFrameView(frameStore, routePath, isRoot, searchParams);

  // The session's host is the frame resolver of every render surface.
  const frameResolver = usePageRenderHost();

  // Reported by the renderer below, which only exists once the route resolves.
  const [stable, setStable] = useState(false);

  const view = state.status === 'ready' && state.type === 'frame' ? state.view : null;
  const routeId = view?.page.route.routeId ?? null;
  // Deterministic serialization, so a re-resolution with unchanged values keeps
  // a stable block identity and the engine reconciles in place.
  const frameParamsKey = stringify(view?.page.params ?? EMPTY_PARAMS);
  const routePage = view === null ? undefined : pageOf(view.page.document);

  const rootBlock = useMemo<Block | null>(() => {
    if (routeId === null) {
      return null;
    }
    const params = JSON.parse(frameParamsKey) as Record<string, string>;
    return block('@block/frame', {
      route: routeId,
      params,
      block: normalizePageContent(routePage),
    });
  }, [routeId, frameParamsKey, routePage]);

  // The section the route shows, so a URL naming one renders here exactly as it
  // does in the app.
  const ready = state.status === 'ready' && state.type === 'frame' ? state : null;
  const renderExtend = useRouteRenderExtend({
    section: ready?.section ?? null,
    // The section on screen, which at a page's own URL is its `routes.default`.
    frameId: ready === null ? null : (ready.section?.frameId ?? ready.view.page.route.frameId),
  });

  // An overridden page is not a workspace document, so its statements record
  // the route without a page id.
  const root = useRenderRoot(view === null ? null : pageRenderRoot(view.page, overridden));

  const error =
    overrideError ??
    (state.status === 'error'
      ? state.error.message
      : state.status === 'ready' && state.type !== 'frame'
        ? `${routePath} does not resolve to a frame.`
        : null);

  usePublishedRenderState(error !== null ? 'error' : stable ? 'stable' : 'pending');

  // Drawers opened by blocks anchor here rather than to the viewport, matching
  // the main panel's boundary in the chrome layout.
  const drawerBoundaryRef = useRef<HTMLDivElement | null>(null);

  return (
    <Box
      ref={drawerBoundaryRef}
      height="100vh"
      width="100%"
      position="relative"
      overflow="hidden"
      display="flex"
      flexDirection="column"
      bg="bg"
      color="fg"
    >
      <Box flex="1" minH={0} overflowY="auto">
        <DrawerBoundaryContext.Provider value={drawerBoundaryRef}>
          {error !== null ? (
            <Box padding="2xl">
              <Text color="fg.error">{error}</Text>
            </Box>
          ) : rootBlock !== null && root !== null ? (
            <FrameBlockRenderer
              block={rootBlock}
              extend={renderExtend}
              frameResolver={frameResolver}
              root={root}
              frameId={view?.page.route.frameId ?? null}
              framePath={view?.page.document.path ?? null}
              runtimeId={PRIMARY_RUNTIME_ID}
              onStableChange={setStable}
            />
          ) : null}
        </DrawerBoundaryContext.Provider>
      </Box>
      <ScreenshotBanner />
    </Box>
  );
}

/** The current page override and its replacement count. */
interface CurrentPageOverride {
  value: PageOverride;
  generation: number;
}

const NO_OVERRIDE: CurrentPageOverride = { value: { status: 'absent' }, generation: 0 };

/** Decodes the initial CDP value and accepts replacements in the same document. */
function useInjectedPageOverride(): CurrentPageOverride {
  const [injected, setInjected] = useState<CurrentPageOverride | null>(() => {
    const initial = readInjectedPageOverride();
    return initial.supplied ? { value: decodePageOverride(initial.encoded), generation: 0 } : null;
  });

  useEffect(
    () =>
      installPageOverrideSetter((encoded) => {
        setInjected((previous) => ({
          value: decodePageOverride(encoded ?? undefined),
          generation: (previous?.generation ?? 0) + 1,
        }));
      }),
    [],
  );

  return injected ?? NO_OVERRIDE;
}

/**
 * Converts an override to workspace files and overlay text. Each replacement
 * creates a new store. An unchanged virtual page reuses the same file list.
 * The workspace does not need another file listing.
 */
function useWorkspaceInjection(override: CurrentPageOverride): WorkspaceInjection {
  const file = override.value.status === 'present' ? override.value.file : null;
  const virtual = file !== null && 'virtual' in file ? file.virtual : null;
  const virtualPath = virtual?.path ?? null;
  const virtualText = virtual?.text ?? null;
  const files = useMemo(
    () =>
      virtualPath === null || virtualText === null
        ? NO_FILES
        : [withHash({ path: virtualPath, contents: { string: virtualText } })],
    [virtualPath, virtualText],
  );
  return useMemo(() => {
    const { value } = override;
    const overlay =
      value.status === 'present' && 'overlay' in value.file ? value.file.overlay : null;
    return {
      files,
      overlays: overlay === null ? NO_OVERLAYS : new Map([[overlay.path, overlay.text]]),
    };
  }, [files, override]);
}

/** Mirror the surface's progress onto the document element for an external driver. */
function usePublishedRenderState(value: RenderState): void {
  useEffect(() => {
    document.documentElement.setAttribute(RENDER_STATE_ATTRIBUTE, value);
    return () => document.documentElement.removeAttribute(RENDER_STATE_ATTRIBUTE);
  }, [value]);
}
