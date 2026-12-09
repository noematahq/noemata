// @vitest-environment happy-dom
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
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
import { InspectableComponent } from './inspectable_component.tsx';
import type { InspectChatBlock } from './inspect_mode_context.tsx';
import { InspectModeProvider } from './inspect_mode_provider.tsx';

afterEach(() => {
  cleanup();
});

/** The engine-backed fixture every render needs: the renderer always provides both. */
interface EngineFixture {
  nodeId: string;
  renderContext: ComponentRenderContextValue;
}

interface InspectableOptions {
  fill?: boolean;
  onOpenInEditor?: (location?: NodeSourceLocation) => void;
  onOpenInDebug?: (nodeId: string) => void;
  onCopyScreenshot?: (image: Promise<Blob>) => void;
  onCopySource?: (captured: ReadonlyArray<CapturedStandaloneBlock | null>) => void;
  onAddToChat?: (blocks: ReadonlyArray<InspectChatBlock | null>) => void;
  onDeactivate?: () => void;
  /** A second boundary under the same provider. */
  sibling?: ReactNode;
}

function inspectableTree(
  active: boolean,
  child: ReactNode,
  fixture: EngineFixture,
  options?: InspectableOptions,
) {
  return (
    <ChakraProvider value={defaultSystem}>
      <ComponentRenderContext.Provider value={fixture.renderContext}>
        <InspectModeProvider
          active={active}
          onOpenInEditor={options?.onOpenInEditor}
          onOpenInDebug={options?.onOpenInDebug}
          onCopyScreenshot={options?.onCopyScreenshot}
          onCopySource={options?.onCopySource}
          onAddToChat={options?.onAddToChat}
          onDeactivate={options?.onDeactivate}
        >
          <InspectableComponent nodeId={fixture.nodeId} fill={options?.fill}>
            {child}
          </InspectableComponent>
          {options?.sibling ? (
            <InspectableComponent nodeId={fixture.nodeId}>{options.sibling}</InspectableComponent>
          ) : null}
        </InspectModeProvider>
      </ComponentRenderContext.Provider>
    </ChakraProvider>
  );
}

function renderInspectable(
  active: boolean,
  child: ReactNode,
  fixture: EngineFixture,
  options?: InspectableOptions,
) {
  return render(inspectableTree(active, child, fixture, options));
}

/** The menu actions by label, in render order. */
function actionLabels(): string[] {
  return screen.queryAllByRole('menuitem').map((item) => item.textContent ?? '');
}

/** The shield mounted alongside the child with `testId`. */
function shieldOf(testId: string): Element {
  const child = screen.getByTestId(testId);
  return [...child.parentElement!.children].find((node) => node !== child)!;
}

function openShieldActions(): void {
  fireEvent.click(shieldOf('child'));
}

/** Which of the two boundaries show as selected. */
function selectedBoundaries(): string[] {
  return ['child', 'sibling'].filter((testId) => shieldOf(testId).hasAttribute('data-selected'));
}

describe('InspectableComponent', () => {
  it('renders only its child when inspect mode is off', async () => {
    const { dispose, ...fixture } = await setupEngine();
    renderInspectable(false, <div data-testid="child">content</div>, fixture);
    const wrapper = screen.getByTestId('child').parentElement;

    expect(screen.getByTestId('child').textContent).toBe('content');
    // No shield sibling, no actions.
    expect(wrapper?.children.length).toBe(1);
    expect(screen.queryByText('Open in editor')).toBeNull();
    dispose();
  });

  it('mounts a shield alongside the child when active and opens actions on click', async () => {
    const { dispose, ...fixture } = await setupEngine();
    renderInspectable(true, <div data-testid="child">content</div>, fixture, {
      onOpenInEditor: noop,
    });
    const child = screen.getByTestId('child');
    const wrapper = child.parentElement!;

    // The shield is a sibling of the child (so the block stays mounted, and the
    // block's own overflow can't clip the shield).
    expect(wrapper.children.length).toBe(2);

    openShieldActions();
    expect(screen.getByText('Open in editor')).toBeTruthy();
    dispose();
  });

  it('places a nested boundary shield after the outer shield so it paints above it', async () => {
    const { dispose, ...fixture } = await setupEngine();
    renderInspectable(
      true,
      <InspectableComponent nodeId={fixture.nodeId}>
        <div data-testid="inner">content</div>
      </InspectableComponent>,
      fixture,
    );
    const innerWrapper = screen.getByTestId('inner').parentElement!;
    const outerWrapper = innerWrapper.parentElement!;
    const [outerShield, innerShield] = [outerWrapper.children[0], innerWrapper.children[0]];

    expect(outerWrapper.children[1]).toBe(innerWrapper);
    expect(innerWrapper.children[1]).toBe(screen.getByTestId('inner'));
    expect(
      outerShield.compareDocumentPosition(innerShield) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    dispose();
  });

  it('is a layout-transparent flex wrapper that adopts the child grow', async () => {
    const { dispose, ...fixture } = await setupEngine();
    // The wrapper is always a positioned flex column (containing block for the
    // shield + lets the child fill it); it grows only when the child fills.
    renderInspectable(false, <div data-testid="child">content</div>, fixture, { fill: false });
    const wrapper = () => screen.getByTestId('child').parentElement!;
    expect(wrapper().style.position).toBe('relative');
    expect(wrapper().style.display).toBe('flex');
    // A content-sized child must not stretch the wrapper to fill its slot.
    expect(wrapper().style.flex).toBe('');
    // The parent's cross-axis alignment centers the wrapper in table cells.
    expect(wrapper().style.alignSelf).toBe('');
    cleanup();

    renderInspectable(false, <div data-testid="child">content</div>, fixture, { fill: true });
    // A filling child makes the wrapper grow into its slot.
    expect(wrapper().style.flexGrow).toBe('1');
    dispose();
  });

  it('offers every action when their hosts are present', async () => {
    const { dispose, ...fixture } = await setupEngine();
    renderInspectable(true, <div data-testid="child">content</div>, fixture, {
      onOpenInEditor: noop,
      onOpenInDebug: noop,
      onCopyScreenshot: noop,
      onCopySource: noop,
      onAddToChat: noop,
    });

    openShieldActions();
    // The selection → callback dispatch goes through `Menu.Root` onSelect, which
    // jsdom/happy-dom can't drive (the Ark pointerup re-dispatch isn't
    // reproduced); `inspect_action.test.ts` covers that mapping directly.
    expect(actionLabels()).toEqual(['Open in editor', 'Debug', 'Copy', 'Add to chat']);
    dispose();
  });

  it('offers only what the host provides, leaving the rest out', async () => {
    // A `.md` route's shape: the screenshot reads pixels off the boundary, so it
    // is hosted; the rest need an authored source location a cell has none of.
    const { dispose, ...fixture } = await setupEngine();
    renderInspectable(true, <div data-testid="child">content</div>, fixture, {
      onCopyScreenshot: noop,
    });

    openShieldActions();
    expect(actionLabels()).toEqual(['Copy screenshot']);
    dispose();
  });

  it('offers only the group actions while several blocks are selected', async () => {
    const { dispose, ...fixture } = await setupEngine();
    renderInspectable(true, <div data-testid="child">content</div>, fixture, {
      onOpenInEditor: noop,
      onOpenInDebug: noop,
      onCopyScreenshot: noop,
      onCopySource: noop,
      onAddToChat: noop,
      sibling: <div data-testid="sibling">more</div>,
    });

    fireEvent.click(shieldOf('child'));
    fireEvent.click(shieldOf('sibling'), { metaKey: true });
    expect(selectedBoundaries()).toEqual(['child', 'sibling']);
    // A modifier click closes the menu; a right-click opens it for the selection.
    expect(actionLabels()).toEqual([]);
    fireEvent.contextMenu(shieldOf('child'));
    expect(actionLabels()).toEqual(['Copy', 'Add to chat']);

    // A shift-click on a selected block removes it; a right-click on the
    // remaining block offers its own actions again.
    fireEvent.click(shieldOf('child'), { shiftKey: true });
    expect(selectedBoundaries()).toEqual(['sibling']);
    fireEvent.contextMenu(shieldOf('sibling'));
    expect(actionLabels()).toContain('Open in editor');

    // A plain click selects only the clicked block.
    fireEvent.click(shieldOf('child'));
    expect(selectedBoundaries()).toEqual(['child']);
    dispose();
  });

  it('clears the selection when inspect mode turns off', async () => {
    const { dispose, ...fixture } = await setupEngine();
    const options = { onCopyScreenshot: noop, sibling: <div data-testid="sibling">more</div> };
    const child = <div data-testid="child">content</div>;
    const view = renderInspectable(true, child, fixture, options);
    openShieldActions();
    expect(selectedBoundaries()).toEqual(['child']);
    // The menu sets up its dismissal a frame after it opens; let that run
    // before the menu unmounts.
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

    view.rerender(inspectableTree(false, child, fixture, options));
    expect(actionLabels()).toEqual([]);
    view.rerender(inspectableTree(true, child, fixture, options));
    expect(selectedBoundaries()).toEqual([]);
    expect(actionLabels()).toEqual([]);
    dispose();
  });

  it('opens no menu at all when the host provides nothing', async () => {
    const { dispose, ...fixture } = await setupEngine();
    renderInspectable(true, <div data-testid="child">content</div>, fixture);

    openShieldActions();
    expect(actionLabels()).toEqual([]);
    dispose();
  });
});

/**
 * A settled engine rendering a one-panel frame, plus the boundary's node id
 * and the render context the component reads the engine from — the fixture
 * every render needs, since the renderer always provides both in production.
 */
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
