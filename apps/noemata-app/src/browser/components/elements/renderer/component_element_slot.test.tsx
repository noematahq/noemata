// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { act, cleanup, render } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import { RuntimeError } from '@noemata/frames/shared/blocks/runtime/engine_errors.ts';
import { Registry } from '@noemata/frames/shared/blocks/runtime/registry.ts';
import { Engine } from '@noemata/frames/shared/blocks/runtime/engine.ts';
import type { Reducer } from '@noemata/frames/shared/blocks/runtime/reducer.ts';
import type { ExpressionInstanceClass } from '@noemata/frames/shared/blocks/runtime/expressions/expression_instance.ts';
import { staticFrameResolver } from '@noemata/frames/shared/blocks/nodes/testing/static_frame_resolver.ts';
import type { SnapshotNode } from '@noemata/frames/shared/blocks/runtime/snapshot.ts';
import type { AnyComponent } from '@noemata/frames/browser/components/component.ts';
import {
  ComponentRenderContext,
  type ComponentRenderContextValue,
} from '@noemata/frames/browser/renderer/component_render_context.tsx';
import { defer } from '@noemata/std/defer.ts';
import { holdCounter } from '../testing/hold_counter.ts';
import { ComponentElementSlot } from './component_element_slot.tsx';
import { REVALIDATION_DELAY_MS } from './states/revalidation_delay.ts';

/**
 * `@element/grid` is the one reservable type (see `reservable.ts`); a resolved
 * node of this type renders the `[data-reserve-id]` measurement wrapper that
 * carries the reserved `min-height`.
 */
const GRID_NODE: SnapshotNode = {
  id: '$/0',
  type: '@element/grid',
  props: { children: null },
};

/** A non-reservable type renders no measurement wrapper at all. */
const TEXT_NODE: SnapshotNode = {
  id: '$/0',
  type: '@element/text',
  props: { children: null },
};

/**
 * An element whose component returns several roots rather than one — the shape
 * `@element/button` takes (its button plus its children).
 */
const MULTI_ROOT_NODE: SnapshotNode = {
  id: '$/0',
  type: '@element/multi-root',
  props: { children: null },
};

// A bare engine — the slot only dereferences it on the error path (which these
// happy-path renders never hit), so it needs no registries or wasm-backed
// expression types, just to satisfy the context type.
const frameResolver = staticFrameResolver(async () => {
  throw new Error('frameResolver is unused in these happy-path slot tests');
});
const engine = new Engine({
  registries: {
    reducer: new Registry<Reducer>(),
    compiler: new Registry<ExpressionInstanceClass>(),
  },
  frameResolver,
});

const GridStub: AnyComponent = () => <div data-testid="grid" />;
const TextStub: AnyComponent = ({ nodeId }: { nodeId?: string }) => (
  <div data-testid="text" data-node-id={nodeId} />
);
const InspectableStub: AnyComponent = ({
  nodeId,
  children,
}: {
  nodeId?: string;
  children?: React.ReactNode;
}) => (
  <div data-testid="inspectable" data-node-id={nodeId}>
    {children}
  </div>
);
const PanelStub: AnyComponent = ({ children }: { children?: React.ReactNode }) => (
  <div data-testid="panel">{children}</div>
);
const MultiRootStub: AnyComponent = () => (
  <>
    <div data-testid="multi-root-part" />
    <div data-testid="multi-root-part" />
  </>
);

let registry: Registry<AnyComponent>;

beforeAll(async () => {
  registry = new Registry<AnyComponent>();
  // FactoryLoader is `() => Promise<() => Component>` — the loader resolves to a
  // factory that returns the component.
  registry.register('@element/grid', () => Promise.resolve(() => GridStub));
  registry.register('@element/text', () => Promise.resolve(() => TextStub));
  registry.register('@element/inspectable', () => Promise.resolve(() => InspectableStub));
  registry.register('@element/panel', () => Promise.resolve(() => PanelStub));
  registry.register('@element/multi-root', () => Promise.resolve(() => MultiRootStub));
  // Warm all so `registry.get` resolves synchronously during render (no Suspense).
  await Promise.all([
    registry.get('@element/grid'),
    registry.get('@element/text'),
    registry.get('@element/inspectable'),
    registry.get('@element/panel'),
    registry.get('@element/multi-root'),
  ]);
});

afterAll(() => engine.dispose());
afterEach(cleanup);

function renderSlot(node: SnapshotNode, overrides: Partial<ComponentRenderContextValue>) {
  const value: ComponentRenderContextValue = {
    engine,
    registry,
    frameId: 'frame-1',
    reservations: { get: () => undefined },
    stable: false,
    holdStable: () => () => {},
    ...overrides,
  };
  return render(
    // The stale states render Chakra primitives (scrim, spinner), which need
    // the design system in context; the resolved paths are unaffected by it.
    <ChakraProvider value={system}>
      <ComponentRenderContext.Provider value={value}>
        <ComponentElementSlot node={node} />
      </ComponentRenderContext.Provider>
    </ChakraProvider>,
  );
}

/** The `StaleFrame` div the slot always wraps resolved content in. */
function staleFrame(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>(':scope > div');
}

function reserveWrapper(container: HTMLElement): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-reserve-id]');
}

describe('ComponentElementSlot height reservation', () => {
  it('applies the reserved min-height while the frame is pre-settle', () => {
    const { container } = renderSlot(GRID_NODE, {
      reservations: { get: (id) => (id === '$/0' ? 200 : undefined) },
      stable: false,
    });

    expect(reserveWrapper(container)?.style.minHeight).toBe('200px');
  });

  it('releases the reserved min-height once the frame has settled', () => {
    // The wrapper stays in the DOM (so the settle pass can still measure it),
    // but the min-height is dropped so a later width change can't leave a stale
    // height stuck on now-live content.
    const { container } = renderSlot(GRID_NODE, {
      reservations: { get: () => 200 },
      stable: true,
    });

    const wrapper = reserveWrapper(container);
    expect(wrapper).not.toBeNull();
    expect(wrapper?.style.minHeight).toBe('');
  });

  it('applies no min-height pre-settle when nothing is reserved yet', () => {
    const { container } = renderSlot(GRID_NODE, {
      reservations: { get: () => undefined },
      stable: false,
    });

    expect(reserveWrapper(container)?.style.minHeight).toBe('');
  });

  it('never wraps a non-reservable type, settled or not', () => {
    const { container } = renderSlot(TEXT_NODE, {
      reservations: { get: () => 200 },
      stable: false,
    });

    expect(reserveWrapper(container)).toBeNull();
  });
});

describe('ComponentElementSlot boundary skeleton height', () => {
  /** An inspect boundary whose deferred child is still on its first load. */
  function boundary(child: SnapshotNode): SnapshotNode {
    return {
      id: '$/0',
      type: '@element/inspectable',
      props: { fill: false, children: child },
    };
  }

  const LOADING_PANEL: SnapshotNode = {
    id: '$/0/0',
    type: '@block/kv',
    props: null,
    suspended: true,
  };

  function renderBoundary(node: SnapshotNode, stable: boolean) {
    return renderSlot(node, {
      reservations: { get: (id) => (id === '$/0' ? 92 : undefined) },
      stable,
    });
  }

  function skeletons(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll<HTMLElement>('[data-testid="block-skeleton"]')];
  }

  it("sizes the boundary's first-load skeleton to the boundary's recorded height", () => {
    const { container } = renderBoundary(boundary(LOADING_PANEL), false);

    expect(skeletons(container).map((el) => getComputedStyle(el).minHeight)).toEqual(['92px']);
  });

  it("sizes the skeleton to the boundary's declared height when nothing is recorded", () => {
    const { container } = renderSlot(
      { ...boundary(LOADING_PANEL), props: { fill: false, height: 212, children: LOADING_PANEL } },
      { reservations: { get: () => undefined }, stable: false },
    );

    expect(skeletons(container).map((el) => getComputedStyle(el).minHeight)).toEqual(['212px']);
  });

  it('leaves the skeleton at its own size once the frame has settled', () => {
    const { container } = renderBoundary(boundary(LOADING_PANEL), true);

    expect(skeletons(container).map((el) => getComputedStyle(el).minHeight)).not.toContain('92px');
  });

  it("never hands the boundary's height to a block nested inside its panel", () => {
    const panel: SnapshotNode = {
      id: '$/0/0',
      type: '@element/panel',
      props: { children: { ...LOADING_PANEL, id: '$/0/0/body' } },
    };
    const { container } = renderBoundary(boundary(panel), false);

    expect(skeletons(container)).toHaveLength(1);
    expect(skeletons(container).map((el) => getComputedStyle(el).minHeight)).not.toContain('92px');
  });
});

describe('ComponentElementSlot revalidation', () => {
  /** A refetch: the engine suspended the node, but its last resolved props stand. */
  const REFETCHING_NODE: SnapshotNode = { ...TEXT_NODE, suspended: true };

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function overlay(container: HTMLElement) {
    return container.querySelector('[data-testid="block-loading-overlay"]');
  }

  it('leaves the slot a passthrough while a refetch is inside the delay', () => {
    // Not merely "the scrim hasn't painted": the frame must still be a no-box
    // passthrough, because putting the box up is what resizes the block.
    const { container } = renderSlot(REFETCHING_NODE, {});

    expect(staleFrame(container)?.style.display).toBe('contents');
    expect(overlay(container)).toBeNull();
  });

  it('raises the box and the scrim in the same commit once the delay elapses', () => {
    const { container } = renderSlot(REFETCHING_NODE, {});

    act(() => vi.advanceTimersByTime(REVALIDATION_DELAY_MS));

    const frame = staleFrame(container);
    expect(frame?.style.display).toBe('flex');
    expect(overlay(container)).not.toBeNull();
  });

  it('hands the slot back to the content it boxes', () => {
    // The regression this guards: a plain box severs `height: fill` (which
    // lowers to `flex: 1`), so the content drops to its own height and the
    // panel shrinks for the length of the refetch. The frame is a flex column
    // so a filling child keeps filling — and `min-height: 0` lets it shrink
    // rather than flooring the frame at its content size.
    const { container } = renderSlot(REFETCHING_NODE, {});

    act(() => vi.advanceTimersByTime(REVALIDATION_DELAY_MS));

    const frame = staleFrame(container);
    expect(frame?.style.display).toBe('flex');
    expect(frame?.style.flexDirection).toBe('column');
    expect(frame?.style.minHeight).toBe('0');
    expect(frame?.style.minWidth).toBe('0');
  });

  it('assumes filling for content whose disposition it cannot know', () => {
    // Only the inspect boundary declares its own fill. Shrink-wrapping a
    // filling child collapses it; over-covering a content-sized one only
    // claims empty space, so an unknown disposition takes the filling wrapper.
    const { container } = renderSlot(REFETCHING_NODE, {});

    act(() => vi.advanceTimersByTime(REVALIDATION_DELAY_MS));

    expect(staleFrame(container)?.style.flex).toBe('1 1 0%');
  });

  it('honours an inspect boundary that declares it does not fill', () => {
    const { container } = renderSlot(
      { id: '$/0', type: '@element/inspectable', props: { fill: false, children: null } },
      {},
    );

    act(() => vi.advanceTimersByTime(REVALIDATION_DELAY_MS));

    // Resolved, so the frame is still a passthrough — the declared `fill` only
    // reaches the wrapper once a scrim goes up.
    expect(staleFrame(container)?.style.display).toBe('contents');
  });

  it('leaves multi-root content stacking at its own heights', () => {
    // A component may return several roots (`@element/button` renders its
    // button plus its children). A frame that sized one child to the whole box
    // would stretch the first and reflow the rest.
    const { container } = renderSlot({ ...MULTI_ROOT_NODE, suspended: true }, {});

    act(() => vi.advanceTimersByTime(REVALIDATION_DELAY_MS));

    const frame = staleFrame(container);
    expect(frame?.style.display).toBe('flex');
    expect(frame?.querySelectorAll('[data-testid="multi-root-part"]')).toHaveLength(2);
  });

  it('never remounts the content across the transition', () => {
    const { container } = renderSlot(REFETCHING_NODE, {});
    const before = container.querySelector('[data-testid="text"]');

    act(() => vi.advanceTimersByTime(REVALIDATION_DELAY_MS));

    expect(container.querySelector('[data-testid="text"]')).toBe(before);
  });

  it('boxes a failure over stale content immediately — an error waits for nothing', () => {
    const { container } = renderSlot(
      {
        ...TEXT_NODE,
        error: new RuntimeError({
          pointer: null,
          readablePath: '$/0',
          node: null,
          cause: new Error('Query failed'),
        }),
      },
      {},
    );

    expect(staleFrame(container)?.style.display).toBe('flex');
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
  });
});

describe('ComponentElementSlot inspect boundary', () => {
  it('injects the snapshot node id as the nodeId prop', () => {
    const { getByTestId } = renderSlot(
      { id: '$/0/panels/3', type: '@element/inspectable', props: { fill: false, children: null } },
      {},
    );

    expect(getByTestId('inspectable').getAttribute('data-node-id')).toBe('$/0/panels/3');
  });

  it('leaves other element types without a nodeId prop', () => {
    const { getByTestId } = renderSlot(TEXT_NODE, {});
    expect(getByTestId('text').getAttribute('data-node-id')).toBeNull();
  });
});

describe('ComponentElementSlot lazy components', () => {
  it('renders a component that loads during the render, and renders it again once loaded', async () => {
    const lazy = new Registry<AnyComponent>();
    lazy.register('@element/text', () => Promise.resolve(() => TextStub));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});

    const first = await act(async () => renderSlot(TEXT_NODE, { registry: lazy }));
    expect(first.container.querySelector('[data-testid="text"]')).not.toBeNull();

    const second = renderSlot(TEXT_NODE, { registry: lazy });
    expect(second.container.querySelector('[data-testid="text"]')).not.toBeNull();

    expect(errors.mock.calls).toEqual([]);
    errors.mockRestore();
  });

  it('holds stability while the component code loads', async () => {
    const component = defer<() => AnyComponent>();
    const loading = new Registry<AnyComponent>();
    loading.register('@element/text', () => component.asPromise());
    const holds = holdCounter();

    const { container } = await act(async () =>
      renderSlot(TEXT_NODE, { registry: loading, holdStable: holds.holdStable }),
    );
    const whileLoading = holds.open;
    await act(async () => component.resolve(() => TextStub));

    expect({
      whileLoading,
      afterLoad: holds.open,
      rendered: container.querySelector('[data-testid="text"]') !== null,
    }).toEqual({ whileLoading: 1, afterLoad: 0, rendered: true });
  });

  it('renders a loaded component in the render pass that mounts it', () => {
    const registered = new Registry<AnyComponent>();
    registered.registerValue('@element/text', TextStub);
    const value = (from: Registry<AnyComponent>): ComponentRenderContextValue => ({
      engine,
      registry: from,
      frameId: 'frame-1',
      reservations: { get: () => undefined },
      stable: false,
      holdStable: () => () => {},
    });
    // `act` drains microtasks, which would let a suspended component finish before the assertion.
    const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = environment.IS_REACT_ACT_ENVIRONMENT;
    environment.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      // `registry` loaded its types through a loader, and `registered` holds a registered value.
      for (const from of [registry, registered]) {
        const container = document.createElement('div');
        const root = createRoot(container);
        // A synchronous render commits a suspended component as an empty boundary.
        flushSync(() => {
          root.render(
            <ComponentRenderContext.Provider value={value(from)}>
              <ComponentElementSlot node={TEXT_NODE} />
            </ComponentRenderContext.Provider>,
          );
        });
        expect(container.querySelector('[data-testid="text"]')).not.toBeNull();
        flushSync(() => root.unmount());
      }
    } finally {
      environment.IS_REACT_ACT_ENVIRONMENT = previous;
    }
  });
});
