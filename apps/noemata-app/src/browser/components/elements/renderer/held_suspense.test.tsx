// @vitest-environment happy-dom
import { use, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { defer } from '@noemata/std/defer.ts';
import {
  ComponentRenderContext,
  type ComponentRenderContextValue,
} from '@noemata/frames/browser/renderer/component_render_context.tsx';
import { holdCounter } from '../testing/hold_counter.ts';
import { HeldSuspense } from './held_suspense.tsx';

afterEach(cleanup);

/** Suspends until `ready` resolves, then renders its text. */
function Pending({ ready }: { ready: Promise<string> }) {
  return <span>{use(ready)}</span>;
}

function renderHeld(ready: Promise<string>, wrap: (node: ReactNode) => ReactNode) {
  return render(
    wrap(
      <HeldSuspense fallback={<span>loading</span>}>
        <Pending ready={ready} />
      </HeldSuspense>,
    ),
  );
}

describe('HeldSuspense', () => {
  it('holds the renderer while it shows the fallback', async () => {
    const holds = holdCounter();
    const context: ComponentRenderContextValue = {
      // The boundary reads only `holdStable`.
      engine: undefined!,
      registry: undefined!,
      frameId: null,
      reservations: { get: () => undefined },
      stable: false,
      holdStable: holds.holdStable,
    };
    const ready = defer<string>();
    const { container } = await act(async () =>
      renderHeld(ready.asPromise(), (node) => (
        <ComponentRenderContext.Provider value={context}>{node}</ComponentRenderContext.Provider>
      )),
    );
    const whileLoading = { text: container.textContent, holds: holds.open };
    await act(async () => ready.resolve('done'));

    expect({ whileLoading, loaded: { text: container.textContent, holds: holds.open } }).toEqual({
      whileLoading: { text: 'loading', holds: 1 },
      loaded: { text: 'done', holds: 0 },
    });
  });

  it('shows the fallback outside a frame renderer', async () => {
    const ready = defer<string>();
    const { container } = await act(async () => renderHeld(ready.asPromise(), (node) => node));

    expect(container.textContent).toBe('loading');
  });
});
