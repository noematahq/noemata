// @vitest-environment happy-dom
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import {
  ComponentRenderContext,
  type ComponentRenderContextValue,
} from '@noemata/frames/browser/renderer/component_render_context.tsx';
import { holdCounter } from '../testing/hold_counter.ts';
import { LazyComponent } from './lazy_component.tsx';

/**
 * happy-dom ships no `IntersectionObserver`, and a real one would need real
 * layout regardless. This stub captures the observed node and the callback so a
 * test can drive an intersection by hand — the component's own wiring (observe
 * the mount target, latch once, stop observing) is what's under test.
 */
class IntersectionObserverStub {
  static instances: IntersectionObserverStub[] = [];

  readonly callback: IntersectionObserverCallback;
  readonly root = null;
  readonly rootMargin = '';
  readonly scrollMargin = '';
  readonly thresholds: readonly number[] = [];
  observed: Element[] = [];
  disconnected = false;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    IntersectionObserverStub.instances.push(this);
  }

  observe(element: Element): void {
    this.observed.push(element);
  }

  disconnect(): void {
    this.disconnected = true;
  }

  unobserve(): void {}

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }

  /**
   * Fire the callback as the browser would when the node comes on screen. A
   * disconnected observer delivers nothing, so calling this twice reaches the
   * component only if it failed to stop observing.
   */
  enter(): void {
    this.report(true);
  }

  /** Fire the callback with the initial report for a node that is offscreen. */
  stayOutside(): void {
    this.report(false);
  }

  private report(isIntersecting: boolean): void {
    if (this.disconnected) {
      return;
    }
    this.callback([{ isIntersecting } as IntersectionObserverEntry], this);
  }
}

/**
 * `children` is the element's structured slot record, not React children, so it
 * is passed as a prop object rather than nested — hence the spread.
 */
function renderLazy(props: ComponentProps<typeof LazyComponent>) {
  const context: ComponentRenderContextValue = {
    // The component reads only `holdStable`.
    engine: undefined!,
    registry: undefined!,
    frameId: null,
    reservations: { get: () => undefined },
    stable: false,
    holdStable: holds.holdStable,
  };
  return render(
    <ChakraProvider value={system}>
      <ComponentRenderContext.Provider value={context}>
        <LazyComponent {...props} />
      </ComponentRenderContext.Provider>
    </ChakraProvider>,
  );
}

let holds = holdCounter();

beforeEach(() => {
  holds = holdCounter();
  IntersectionObserverStub.instances = [];
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('@element/lazy', () => {
  it('renders the placeholder and observes its mount target while hidden', () => {
    renderLazy({
      visible: false,
      setVisible: vi.fn(),
      children: <div data-testid="placeholder" />,
    });

    expect(screen.getByTestId('placeholder')).toBeDefined();
    const [observer] = IntersectionObserverStub.instances;
    expect(observer.observed).toHaveLength(1);
    expect(observer.observed[0]).toBe(screen.getByTestId('placeholder').parentElement);
  });

  it('latches visible once and stops observing when the target intersects', () => {
    const setVisible = vi.fn();
    renderLazy({ visible: false, setVisible, children: null });

    const [observer] = IntersectionObserverStub.instances;
    observer.enter();
    observer.enter();

    expect(setVisible).toHaveBeenCalledTimes(1);
    expect(setVisible).toHaveBeenCalledWith(true);
    expect(observer.disconnected).toBe(true);
  });

  it('renders the child and never observes once already visible', () => {
    renderLazy({
      visible: true,
      setVisible: vi.fn(),
      children: <div data-testid="child" />,
    });

    expect(screen.getByTestId('child')).toBeDefined();
    expect(IntersectionObserverStub.instances).toHaveLength(0);
  });

  it.for([
    ['an intersecting', (observer: IntersectionObserverStub) => observer.enter()],
    ['an offscreen', (observer: IntersectionObserverStub) => observer.stayOutside()],
  ] as const)('holds stability while hidden until %s first report', ([, report]) => {
    const setVisible = vi.fn();
    renderLazy({ visible: false, setVisible, children: null });
    const held = holds.open;

    act(() => report(IntersectionObserverStub.instances[0]));

    expect({ held, afterReport: holds.open }).toEqual({ held: 1, afterReport: 0 });
  });

  it('releases its hold when unmounted before the first report', () => {
    const { unmount } = renderLazy({ visible: false, setVisible: vi.fn(), children: null });
    const held = holds.open;

    unmount();

    expect({ held, afterUnmount: holds.open }).toEqual({ held: 1, afterUnmount: 0 });
  });

  it('takes no hold once already visible', () => {
    renderLazy({ visible: true, setVisible: vi.fn(), children: null });

    expect(holds.open).toBe(0);
  });
});
