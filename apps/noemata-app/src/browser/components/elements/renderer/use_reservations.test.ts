// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useReservations } from './use_reservations.ts';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/**
 * Build a measurable subtree: one `[data-reserve-id]` wrapper per entry, each
 * holding a content child whose height is stubbed (happy-dom does no layout).
 */
function reservableRoot(entries: { id: string; height: number; skip?: boolean }[]): HTMLElement {
  const root = document.createElement('div');
  for (const { id, height, skip } of entries) {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-reserve-id', id);
    const child = document.createElement('div');
    if (skip) {
      child.setAttribute('data-reserve-skip', '');
    }
    child.getBoundingClientRect = () => ({ height }) as DOMRect;
    wrapper.appendChild(child);
    root.appendChild(wrapper);
  }
  return root;
}

describe('useReservations', () => {
  it('records the latest measured height, growing or shrinking', () => {
    const { result } = renderHook(() => useReservations('frame-1'));
    const store = result.current;

    act(() => store.recordFromDom(reservableRoot([{ id: 'a', height: 300 }])));
    expect(store.get('a')).toBe(300);

    // A later settle overwrites with the freshly measured height, whether the
    // slot grew or shrank — the applied min-height is gated on settle in the
    // renderer, so the store just needs to track the latest measurement.
    act(() => store.recordFromDom(reservableRoot([{ id: 'a', height: 120 }])));
    expect(store.get('a')).toBe(120);
  });

  it('measures a data-reserve-self element itself rather than its first child', () => {
    const { result } = renderHook(() => useReservations('frame-1'));
    const store = result.current;
    const root = document.createElement('div');
    const boundary = document.createElement('div');
    boundary.setAttribute('data-reserve-id', 'boundary');
    boundary.setAttribute('data-reserve-self', '');
    boundary.getBoundingClientRect = () => ({ height: 92 }) as DOMRect;
    // An inspect boundary's first child is a `display: contents` frame with no box.
    const frame = document.createElement('div');
    frame.getBoundingClientRect = () => ({ height: 0 }) as DOMRect;
    boundary.appendChild(frame);
    root.appendChild(boundary);

    act(() => store.recordFromDom(root));

    expect(store.get('boundary')).toBe(92);
  });

  it('does not record the height of transient (data-reserve-skip) renders', () => {
    const { result } = renderHook(() => useReservations('frame-1'));
    const store = result.current;

    act(() =>
      store.recordFromDom(
        reservableRoot([
          { id: 'real', height: 300 },
          { id: 'empty', height: 40, skip: true },
        ]),
      ),
    );

    expect(store.get('real')).toBe(300);
    expect(store.get('empty')).toBeUndefined();
  });

  it('preserves a prior reservation when the node later settles empty (skip)', () => {
    const { result } = renderHook(() => useReservations('frame-1'));
    const store = result.current;

    // The block resolves with data and learns its tall footprint.
    act(() => store.recordFromDom(reservableRoot([{ id: 'a', height: 300 }])));
    expect(store.get('a')).toBe(300);

    // A later refetch resolves empty — a short render that opts out via skip
    // (e.g. a `BlockEmptyState` carrying `data-reserve-skip`). The tall value
    // must survive so the next load still reserves the data-bearing footprint.
    act(() => store.recordFromDom(reservableRoot([{ id: 'a', height: 40, skip: true }])));
    expect(store.get('a')).toBe(300);
  });

  it('disables persistence when no frame id is given', () => {
    const { result } = renderHook(() => useReservations(null));
    const store = result.current;

    act(() => store.recordFromDom(reservableRoot([{ id: 'a', height: 300 }])));
    expect(store.get('a')).toBeUndefined();
  });
});
