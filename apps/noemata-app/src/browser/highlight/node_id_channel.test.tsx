// @vitest-environment happy-dom
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { createNodeIdChannel } from './node_id_channel.tsx';

afterEach(cleanup);

describe('createNodeIdChannel', () => {
  it('shares one store across the subtree and notifies only the matching selector', () => {
    const channel = createNodeIdChannel();
    let setValue!: (id: string | null) => void;
    const renders: Record<string, number> = { a: 0, b: 0 };

    function Reader({ id }: { id: string }) {
      const store = channel.useStore();
      const matched = useSyncExternalStore(store!.subscribe, () => store!.get() === id);
      renders[id]++;
      return <span data-testid={id}>{String(matched)}</span>;
    }
    function Setter() {
      setValue = channel.useStore()!.set;
      return null;
    }

    const { getByTestId } = render(
      <channel.Provider>
        <Setter />
        <Reader id="a" />
        <Reader id="b" />
      </channel.Provider>,
    );

    expect(getByTestId('a').textContent).toBe('false');
    const bRendersBefore = renders.b;

    act(() => setValue('a'));

    // Only the reader whose selected slice changed flips and re-renders; the
    // other bails out in `useSyncExternalStore` (snapshot unchanged) — the
    // fine-grained subscription that avoids a re-render storm.
    expect(getByTestId('a').textContent).toBe('true');
    expect(getByTestId('b').textContent).toBe('false');
    expect(renders.b).toBe(bRendersBefore);
  });

  it('is inert outside a provider — useStore returns null', () => {
    const channel = createNodeIdChannel();
    let store: unknown = 'unset';
    function Probe() {
      store = channel.useStore();
      return null;
    }
    render(<Probe />);
    expect(store).toBeNull();
  });
});
