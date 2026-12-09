/** Per-file setup for the browser test project. */
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

/**
 * Unmount every root React Testing Library rendered, after each test.
 *
 * RTL registers this hook itself, but only via a global `afterEach` — and this
 * suite runs with `globals: false`, so that registration is a silent no-op and
 * nothing is ever unmounted. Roots then outlive their test, and because
 * `isolate: false` gives every test file in a worker one shared module registry
 * and one shared jsdom `document`, they pile up across the whole worker while
 * still subscribed to whatever module-level store they read. A later write to
 * such a store re-renders those stale roots, and React's act queue is global: a
 * root that keeps re-scheduling work keeps that queue non-empty, so an
 * `await act(async () => …)` in an unrelated test file never resolves and that
 * test times out.
 */
afterEach(() => {
  cleanup();
});

/**
 * jsdom's `Range` implements no layout, so `Range.prototype.getClientRects` and
 * `getBoundingClientRect` are missing entirely (happy-dom ships both). TipTap
 * focuses an editable editor from a `setTimeout(0)` it schedules on mount, and
 * `@tiptap/react` only *schedules* the editor's destruction (a `setTimeout(1)`
 * StrictMode guard) when a component unmounts. Under full-suite load that focus
 * timer can slip past `cleanup()` and fire against the now-detached editor DOM,
 * where ProseMirror's `coordsAtPos` falls to its text-range path and calls
 * `range.getClientRects()` — throwing `getClientRects is not a function` as an
 * unhandled async error that fails whatever test happens to be running. Standalone
 * the timer fires while the DOM is still mounted (the element path, which jsdom
 * implements), so the gap only surfaces as a non-deterministic full-run flake.
 *
 * Polyfilling the missing methods to return empty/zero geometry makes that stray
 * post-teardown measurement a harmless no-op. Layout-dependent assertions are
 * already meaningless in a layout-less DOM, so returning zeros regresses nothing.
 */
function polyfillLayoutMeasurement(proto: {
  getClientRects?: unknown;
  getBoundingClientRect?: unknown;
}) {
  if (typeof proto.getClientRects !== 'function') {
    const getClientRects: typeof proto.getClientRects = () => [];
    proto.getClientRects = getClientRects;
  }
  if (typeof proto.getBoundingClientRect !== 'function') {
    const getBoundingClientRect: typeof proto.getBoundingClientRect = () => ({
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
    });
    proto.getBoundingClientRect = getBoundingClientRect;
  }
}

if (typeof Range !== 'undefined') {
  polyfillLayoutMeasurement(Range.prototype);
}
if (typeof Element !== 'undefined') {
  polyfillLayoutMeasurement(Element.prototype);
}
