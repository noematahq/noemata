import type { RenderTimerange } from './build_render_state.ts';

/**
 * Turn `--window 1h` (a duration) into the timerange `{ from: now-1h, to: now }`.
 *
 * Returns `undefined` when no window was asked for, which is what lets the
 * route's own `settings.default_timerange` apply: the window is seeded as URL
 * state, and that default is URL state too — so seeding one unconditionally
 * would always win, and a frame declaring `7d` would silently be checked at
 * some other window.
 */
export function parseWindow(input: string | undefined): RenderTimerange | undefined {
  return input === undefined ? undefined : { from: `now-${input}`, to: 'now' };
}
