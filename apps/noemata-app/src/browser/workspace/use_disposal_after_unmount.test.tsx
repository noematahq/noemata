// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useDisposalAfterUnmount, type DisposalOrder } from './use_disposal_after_unmount.ts';

afterEach(() => {
  cleanup();
});

/** Calls `dispose` with `name` once `name` left the tree, around `children`. */
function Owner({
  name,
  order,
  dispose,
  children,
}: {
  name: string;
  order: DisposalOrder;
  dispose: (name: string) => void;
  children?: React.ReactNode;
}) {
  useDisposalAfterUnmount(name, dispose, order);
  return children;
}

it('disposes a node host before the frame store above it, and nothing that stays mounted', async () => {
  const log: string[] = [];
  const dispose = (name: string): void => {
    log.push(name);
  };
  const tree = (store: string, host: string) => (
    <StrictMode>
      <Owner name={store} order="frame_store" dispose={dispose}>
        <Owner name={host} order="node_host" dispose={dispose} />
      </Owner>
    </StrictMode>
  );

  const view = render(tree('store 1', 'host 1'));
  await act(async () => {});
  const mounted = [...log];
  view.rerender(tree('store 2', 'host 2'));
  await act(async () => {});
  const replaced = [...log];
  view.unmount();
  await act(async () => {});

  expect({ mounted, replaced, unmounted: log.slice(replaced.length) }).toEqual({
    mounted: [],
    replaced: ['host 1', 'store 1'],
    unmounted: ['host 2', 'store 2'],
  });
});
