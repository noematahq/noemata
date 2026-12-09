import { createMemoryStateEnvironment } from '../blocks/runtime/state/memory_state_environment.ts';
import type { StateEnvironment } from '../blocks/runtime/state/state_environment.ts';

/** A `from`/`to` window seeded as the frame's URL timerange state. */
export interface RenderTimerange {
  from: string;
  to: string;
}

export interface BuildRenderStateOptions {
  /**
   * Window to render at. **Absent leaves `from`/`to` unseeded**, which is what
   * lets the route's own `settings.default_timerange` apply: the frame boundary
   * seeds that default as the initial value of URL-synced state, so a `from`/`to`
   * seeded here always beats it — and every frame would render at one window
   * regardless of what it declares.
   */
  window?: RenderTimerange;
  /** Raw URL params layered over the window, e.g. to pin state the page reads. */
  url?: Record<string, string>;
  /** Stored localStorage entries, keyed by their full (frame-scoped) key. */
  localStorage?: Record<string, unknown>;
}

/**
 * The URL slots a headless render starts with: the run's window, with any
 * explicit `url` entries layered over it one key at a time. Exported because
 * `resolveRenderWindow` has to read the window out of these same slots, and the
 * layering must be stated once for the two to agree.
 */
export function seededUrlState(
  options: Pick<BuildRenderStateOptions, 'window' | 'url'>,
): Record<string, string> {
  const { window, url } = options;
  return { ...(window ? { from: window.from, to: window.to } : {}), ...url };
}

/** The URL / localStorage state a headless render starts from. */
export function buildRenderState(options: BuildRenderStateOptions = {}): StateEnvironment {
  return createMemoryStateEnvironment({
    url: seededUrlState(options),
    local: options.localStorage,
  });
}
