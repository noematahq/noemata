// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import {
  createFrameFixture,
  createMemoryFrameStore,
} from '@noemata/frames/shared/testing/frame_fixture.ts';
import { preloadFrameModules } from '@noemata/frames/shared/blocks/registry/preload_frame_modules.ts';
import { frameModuleRegistries } from '../../components/elements/frame_registries.ts';
import { INDEX_FRAME_ID, useFrameView } from './use_frame_view.ts';

const FRAME = JSON.stringify({ view: { tables: { t: { table: {} } } } });

/** A store over a fixed set of workspace files. */
async function storeOver(filesByPath: Record<string, string>): Promise<FrameStore> {
  return await createMemoryFrameStore(filesByPath);
}

/** Two sibling routes, so navigating between them exercises a `routePath` change. */
async function workspace(): Promise<FrameStore> {
  return await storeOver({
    '@frames/svc/logs.frame.json': FRAME,
    '@frames/svc/traces.frame.json': FRAME,
  });
}

/** One frame with a page above it declaring two sections. */
async function hubWorkspace(): Promise<FrameStore> {
  return await storeOver({
    '@frames/hub/index.frame.json': FRAME,
    '@frames/hub/index.page.json': JSON.stringify({
      title: 'Hub',
      routes: {
        default: 'overview',
        children: {
          overview: { title: 'Overview', block: { '@block/text': { text: 'overview' } } },
          cpu: { title: 'CPU', block: { '@block/text': { text: 'cpu' } } },
        },
      },
      page: { '@block/outlet': {} },
    }),
  });
}

describe('useFrameView', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(['@frames/index.frame.json', '@frames/index/index.frame.json'])(
    'renders the custom home frame at %s',
    async (path) => {
      const store = await storeOver({ [path]: FRAME });
      const { result } = renderHook(() => useFrameView(store, INDEX_FRAME_ID, true, {}));
      await waitFor(() => {
        expect(result.current.status === 'ready' && result.current.type).toBe('frame');
      });
    },
  );
  // The hook warms the frame's lazily-imported `@block/*` modules via
  // `preloadFrameModules`, which costs ~500ms the first time a worker does it.
  // Pay that here instead of inside the `waitFor` windows below, so their
  // deadlines measure the hook and not a cold module graph — under full-suite
  // load that one import alone overruns `waitFor`'s default timeout.
  beforeAll(async () => {
    const [frame, hub] = await Promise.all([
      (await workspace()).resolveView('svc/logs'),
      (await hubWorkspace()).resolveView('hub'),
    ]);
    await Promise.all([
      preloadFrameModules(frame.usedTypes, frameModuleRegistries),
      preloadFrameModules(hub.usedTypes, frameModuleRegistries),
    ]);
  });

  it('keeps the resolved view on screen while the next route resolves', async () => {
    // The regression this guards: reporting `loading` mid-navigation renders a
    // different tree, which unmounts the frame renderer and disposes its
    // engine — so every navigation rebuilt the page from scratch instead of
    // reconciling into the engine already on screen.
    const store = await workspace();
    const { result, rerender } = renderHook(
      ({ path }: { path: string }) => useFrameView(store, path, false, {}),
      { initialProps: { path: 'svc/logs' } },
    );

    await waitFor(() => expect(result.current.status).toBe('ready'));

    rerender({ path: 'svc/traces' });

    // Synchronously after the route changes: still showing the route we came
    // from, never a loading state.
    expect(
      result.current.status === 'ready' ? result.current.routePath : result.current.status,
    ).toBe('svc/logs');

    await waitFor(() => {
      expect(result.current.status === 'ready' && result.current.routePath).toBe('svc/traces');
    });
  });

  it('reports loading before the initial view has resolved', async () => {
    const store = await workspace();
    const { result } = renderHook(() => useFrameView(store, 'svc/logs', false, {}));

    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
  });

  it('names the section a path points at, below its page in the trail', async () => {
    const store = await hubWorkspace();
    const { result } = renderHook(() => useFrameView(store, 'hub/cpu', false, {}));

    await waitFor(() => expect(result.current.status).toBe('ready'));
    const state = result.current;
    expect(
      state.status === 'ready' &&
        state.type === 'frame' && {
          // The page is what the engine mounts and stays mounted across sections.
          mounts: state.view.page.route.frameId,
          section: state.section?.key,
          leaf: state.leaf.frameId,
          title: state.leaf.title,
          trail: state.breadcrumbs.map((crumb) => crumb.title),
          // A section is authored in its page, so one file backs the whole route.
          file: state.file.path,
        },
    ).toEqual({
      mounts: 'hub',
      section: 'cpu',
      leaf: 'hub/cpu',
      title: 'CPU',
      trail: ['Hub'],
      file: '@frames/hub/index.page.json',
    });
  });

  it('names the page itself at its own URL, with its default section shown', async () => {
    const store = await hubWorkspace();
    const { result } = renderHook(() => useFrameView(store, 'hub', false, {}));

    await waitFor(() => expect(result.current.status).toBe('ready'));
    const state = result.current;
    expect(
      state.status === 'ready' &&
        state.type === 'frame' && {
          section: state.section?.key,
          leaf: state.leaf.frameId,
          title: state.leaf.title,
          trail: state.breadcrumbs.map((crumb) => crumb.title),
        },
    ).toEqual({ section: 'overview', leaf: 'hub', title: 'Hub', trail: [] });
  });

  it('reports loading when navigating away from the home stub', async () => {
    const store = await workspace();
    const { result, rerender } = renderHook(
      ({ path, isRoot }: { path: string; isRoot: boolean }) =>
        useFrameView(store, path, isRoot, {}),
      { initialProps: { path: INDEX_FRAME_ID, isRoot: true } },
    );

    await waitFor(() => {
      expect(result.current.status === 'ready' && result.current.type).toBe('home');
    });

    rerender({ path: 'svc/logs', isRoot: false });

    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
  });

  it('re-resolves a route in place once its broken frame is fixed', async () => {
    const path = '@frames/svc/logs.frame.json';
    const files = await createFrameFixture({
      [path]: JSON.stringify({ title: 'not a frame field' }),
    });
    const store = files.store();
    // The hook reports a failed resolve to the console.
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { result } = renderHook(() => useFrameView(store, 'svc/logs', false, {}));
      await waitFor(() => expect(result.current.status).toBe('error'));

      await files.write(path, FRAME);
      await waitFor(() => expect(result.current.status).toBe('ready'));
    } finally {
      consoleError.mockRestore();
      store.dispose();
    }
  });
});
