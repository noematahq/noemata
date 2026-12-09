import { map, type Observable } from 'rxjs';
import type {
  FrameEntry,
  FrameSearchEmission,
} from '@noemata/frames/shared/store/frame_store_types.ts';
import { createFrameTitleRenderer } from '@noemata/frames/shared/document/render_frame_title.ts';
import { parseFrameId } from '@noemata/frames/shared/store/frame_id.ts';
import { matchRoute } from '@noemata/frames/shared/store/route_trie.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { FrameCatalog } from '@noemata/frames/shared/store/frame_catalog.ts';
import noemataIconDark from '@noemata/integrations/noemata/frames/icon-dark.svg?raw';
import noemataIconLight from '@noemata/integrations/noemata/frames/icon-light.svg?raw';
import { STORY_ROUTE_TRIE } from '../../testing/story_workspace.ts';
import type { WorkspaceContextValue } from '../workspace_types.ts';

/** The frames the mocked catalog searches. */
const CANNED_FRAMES = [
  { id: '@opentelemetry/services', title: 'Services', params: {} },
  { id: '@opentelemetry/logs', title: 'Logs', params: {} },
  { id: '@opentelemetry/traces', title: 'Traces', params: {} },
  { id: 'services/checkout', title: 'Checkout', params: {} },
] as unknown as FrameEntry[];

/** The canned frames matching `query` — the mock's stand-in for a real search. */
function matchFrames(query: string): FrameEntry[] {
  const needle = query.trim().toLowerCase();
  return needle
    ? CANNED_FRAMES.filter(
        (frame) =>
          frame.id.toLowerCase().includes(needle) || frame.title.toLowerCase().includes(needle),
      )
    : CANNED_FRAMES;
}

const frameCatalog: Pick<FrameCatalog, 'find' | 'search$'> = {
  find: async (query: string) => matchFrames(query),
  search$: (query$: Observable<string>): Observable<FrameSearchEmission> =>
    query$.pipe(map((query) => ({ entries: matchFrames(query), pending: false }))),
};

const frameStore: Pick<FrameStore, 'resolveSettings' | 'matchRoutePath'> = {
  // A canned pack default, so a story's unpinned cell shows an inherited
  // window rather than falling back to the built-in.
  resolveSettings: async () => ({ default_timerange: { from: 'now-24h' } }),
  matchRoutePath: (routePath: string) => matchRoute(STORY_ROUTE_TRIE, parseFrameId(routePath)),
};

/**
 * Storybook mock for `useWorkspaceContext` (swapped in by the `__mocks__`
 * resolver in `.storybook/main.ts`), so components that read the workspace's
 * {@link WorkspaceContextValue.frameCatalog} — the notebook cell header's frame
 * picker, the frames home page — work without a live `WorkspaceProvider`.
 *
 * `frameTitles` is the real renderer — it needs nothing but its own cache — and
 * `matchRoutePath` runs the real `matchRoute` over the story workspace's trie,
 * so a story's idea of which route is open comes from the shipped matcher. It
 * does restate how `FrameStore` composes those two calls; if that composition
 * changes, this has to follow. The rest of the context — `workspace`, and every
 * other member of `FrameStore` — is left unimplemented, which is what the cast
 * below stands for.
 */
/** The shipped Noemata icons by story workspace path; other `.svg` reads fail. */
const STORY_SVGS: Readonly<Record<string, string>> = {
  '@frames/@noemata/icon-light.svg': noemataIconLight,
  '@frames/@noemata/icon-dark.svg': noemataIconDark,
};

const workingDirectory: Pick<WorkspaceContextValue['workingDirectory'], 'read' | 'subscribe'> = {
  read: async ({ path }) => {
    const svg = STORY_SVGS[path];
    if (svg === undefined) {
      throw new Error(`The story workspace has no file at ${path}.`);
    }
    return { path, hash: 'story', contents: { string: svg } };
  },
  subscribe: () => () => {},
};

const fakeWorkspace = {
  frameCatalog,
  frameStore,
  workingDirectory,
  frameTitles: createFrameTitleRenderer(),
} as unknown as WorkspaceContextValue;

export function useWorkspaceContext(): WorkspaceContextValue {
  return fakeWorkspace;
}
