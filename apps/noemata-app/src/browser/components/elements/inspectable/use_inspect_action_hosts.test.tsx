// @vitest-environment happy-dom
import type { ReactNode, RefObject } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import noop from 'lodash-es/noop.js';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { CapturedStandaloneBlock } from '@noemata/frames/shared/blocks/runtime/capture/build_standalone_block.ts';
import type { NodeSourceLocation } from '@noemata/frames/shared/blocks/runtime/node_source_location.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { createMockFrameRuntime } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { createTestEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_test_engine.ts';
import { ComponentRenderContext } from '@noemata/frames/browser/renderer/component_render_context.tsx';
import type { ComponentRenderContextValue } from '@noemata/frames/browser/renderer/component_render_context.tsx';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { SCREENSHOT_BANNER_LOGO } from '../../../../shared/render/screenshot_banner.ts';
import { captureNodesImage } from './capture_nodes_image.ts';
import type { InspectChatBlock } from './inspect_mode_context.tsx';
import { InspectModeProvider } from './inspect_mode_provider.tsx';
import { useInspectActionHosts } from './use_inspect_action_hosts.ts';

// snapDOM rasterizes through a real browser; the hook's contract is only that
// it hands the boundary's element to the capture and the capture to the page.
// Reset cached callers before mocking the browser-only capture implementation.
vi.hoisted(() => {
  vi.resetModules();
});
vi.mock('./capture_nodes_image.ts', () => ({ captureNodesImage: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.mocked(captureNodesImage).mockReset();
});

interface Destinations {
  onOpenInEditor?: (location?: NodeSourceLocation) => void;
  onOpenInDebug?: (nodeId: string) => void;
  onCopyScreenshot?: (image: Promise<Blob>) => void;
  onCopySource?: (captured: ReadonlyArray<CapturedStandaloneBlock | null>) => void;
  onAddToChat?: (blocks: ReadonlyArray<InspectChatBlock | null>) => void;
  onDeactivate?: () => void;
}

function renderHosts(
  nodeId: string,
  renderContext: ComponentRenderContextValue,
  destinations: Destinations = {},
  boundary: RefObject<HTMLElement | null> = { current: document.createElement('div') },
) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ComponentRenderContext.Provider value={renderContext}>
      <InspectModeProvider active {...destinations}>
        {children}
      </InspectModeProvider>
    </ComponentRenderContext.Provider>
  );
  return renderHook(() => useInspectActionHosts(nodeId, boundary).hosts, { wrapper }).result;
}

describe('useInspectActionHosts', () => {
  it('binds only the actions the page hosts', async () => {
    const { dispose, nodeId, renderContext } = await setupEngine();

    const none = renderHosts(nodeId, renderContext);
    expect(Object.keys(none.current)).toEqual([]);

    const all = renderHosts(nodeId, renderContext, {
      onOpenInEditor: noop,
      onOpenInDebug: noop,
      onCopyScreenshot: noop,
      onCopySource: noop,
      onAddToChat: noop,
    });
    expect(Object.keys(all.current).sort()).toEqual([
      'onAddToChat',
      'onCopyScreenshot',
      'onCopySource',
      'onOpenInDebug',
      'onOpenInEditor',
    ]);
    dispose();
  });

  it('resolves the source through the engine at click time, then exits inspect mode', async () => {
    const { engine, dispose, nodeId, renderContext } = await setupEngine();
    const calls: Array<NodeSourceLocation | undefined> = [];
    const onDeactivate = vi.fn();

    const hosts = renderHosts(nodeId, renderContext, {
      onOpenInEditor: (location) => calls.push(location),
      onDeactivate,
    });
    hosts.current.onOpenInEditor!();

    expect(calls).toEqual([engine.getNodeSourceLocation(nodeId)]);
    expect(calls[0]?.path).toBe('@frames/test.frame.json');
    expect(onDeactivate).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('falls back to an unresolved location when the node has no authored source', async () => {
    const { dispose, renderContext } = await setupEngine();
    const calls: Array<NodeSourceLocation | undefined> = [];

    // A node the engine cannot resolve (e.g. disposed or synthetic).
    const hosts = renderHosts('$/does-not-exist', renderContext, {
      onOpenInEditor: (location) => calls.push(location),
    });
    hosts.current.onOpenInEditor!();

    expect(calls).toEqual([undefined]);
    dispose();
  });

  it('opens the debug panel by the readable node id, then exits inspect mode', async () => {
    const { engine, dispose, nodeId, renderContext } = await setupEngine();
    const calls: string[] = [];
    const onDeactivate = vi.fn();

    const hosts = renderHosts(nodeId, renderContext, {
      onOpenInDebug: (id) => calls.push(id),
      onDeactivate,
    });
    hosts.current.onOpenInDebug!();

    expect(calls).toEqual([engine.readableNodeId(nodeId)]);
    expect(onDeactivate).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('captures the boundary element and hands the pending image over, then exits inspect mode', async () => {
    const { dispose, nodeId, renderContext } = await setupEngine();
    const element = document.createElement('div');
    const image = Promise.resolve(new Blob());
    vi.mocked(captureNodesImage).mockReturnValue(image);
    const captured: Array<Promise<Blob>> = [];
    const onDeactivate = vi.fn();

    const hosts = renderHosts(
      nodeId,
      renderContext,
      { onCopyScreenshot: (result) => captured.push(result), onDeactivate },
      { current: element },
    );
    hosts.current.onCopyScreenshot!();

    expect(captureNodesImage).toHaveBeenCalledWith([element], {
      logoSrc: SCREENSHOT_BANNER_LOGO.light,
    });
    // The *pending* capture reaches the destination — awaiting it here would
    // outlive the click's user activation in the real thing.
    expect(captured).toEqual([image]);
    expect(onDeactivate).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('hands the block over as an authoring-mode capture, then exits inspect mode', async () => {
    const { page, dispose, nodeId, renderContext } = await setupEngine();
    const calls: Array<ReadonlyArray<CapturedStandaloneBlock | null>> = [];
    const onDeactivate = vi.fn();

    const hosts = renderHosts(nodeId, renderContext, {
      onCopySource: (captured) => calls.push(captured),
      onDeactivate,
    });
    hosts.current.onCopySource!();

    expect(calls.map((captured) => captured.map((block) => block?.block))).toEqual([[page]]);
    expect(onDeactivate).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('adds the agent-mode capture and a bannerless screenshot to the chat, then exits inspect mode', async () => {
    const { page, dispose, nodeId, renderContext } = await setupEngine();
    const element = document.createElement('div');
    const image = Promise.resolve(new Blob());
    vi.mocked(captureNodesImage).mockReturnValue(image);
    const calls: Array<ReadonlyArray<InspectChatBlock | null>> = [];
    const onDeactivate = vi.fn();

    const hosts = renderHosts(
      nodeId,
      renderContext,
      { onAddToChat: (blocks) => calls.push(blocks), onDeactivate },
      { current: element },
    );
    hosts.current.onAddToChat!();

    expect(calls.map((blocks) => blocks.map((block) => block?.captured.block))).toEqual([[page]]);
    expect(calls[0]![0]?.captured.capture.source?.path).toBe('@frames/test.frame.json');
    expect(calls[0]![0]?.screenshot).toBe(image);
    expect(captureNodesImage).toHaveBeenCalledWith([element], {
      logoSrc: null,
      dpr: 1,
      onDOMRead: expect.any(Function),
    });
    expect(onDeactivate).toHaveBeenCalledTimes(1);

    // The block reports the DOM as read when the capture does.
    let domRead = false;
    void calls[0]![0]!.domRead.then(() => {
      domRead = true;
    });
    await Promise.resolve();
    expect(domRead).toBe(false);
    vi.mocked(captureNodesImage).mock.calls[0]![1].onDOMRead!();
    await calls[0]![0]!.domRead;
    expect(domRead).toBe(true);
    dispose();
  });

  it('takes no screenshot for a block without authored source', async () => {
    const { dispose, renderContext } = await setupEngine();
    const calls: Array<ReadonlyArray<InspectChatBlock | null>> = [];

    const hosts = renderHosts('$/does-not-exist', renderContext, {
      onAddToChat: (blocks) => calls.push(blocks),
    });
    hosts.current.onAddToChat!();

    expect(calls).toEqual([[null]]);
    expect(captureNodesImage).not.toHaveBeenCalled();
    dispose();
  });
});

/** A settled engine rendering a one-panel frame, plus the boundary's node id. */
async function setupEngine() {
  const frameDocument = MergedDocument.fromText(
    frameDocumentKind,
    `{
  "page": { "@block/panel": { "title": "Inline", "@block/text": "body" } }
}`,
    { path: '@frames/test.frame.json', cached: testInterning.cached },
  );
  const page = (frameDocument.definition as unknown as { page: object }).page;
  const engine = await createTestEngine(
    undefined,
    undefined,
    noop,
    createMockFrameRuntime({ document: frameDocument }),
  );
  engine.render(page as Parameters<typeof engine.render>[0]);
  await engine.waitUntilSettled();
  const nodeId = engine.buildSnapshot().root!.id;
  const renderContext: ComponentRenderContextValue = {
    engine,
    registry: undefined!,
    frameId: null,
    reservations: { get: () => undefined },
    stable: true,
    holdStable: () => () => {},
  };
  const dispose = () => {
    engine.dispose();
  };
  return { engine, frameDocument, page, nodeId, renderContext, dispose };
}
