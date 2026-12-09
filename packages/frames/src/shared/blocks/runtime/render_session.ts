import { createContextKey } from './context/context_key.ts';

/**
 * One engine render session and the render within it.
 *
 * A **session** is the engine's lifetime — one page view of a frame. Its id is
 * stable across refreshes/re-queries (they run on the same engine) and fresh
 * per page view (navigation/remount builds a new engine).
 *
 * A **render** is one settle burst within the session. {@link index} counts
 * renders within the session, 0-based: `0` is the initial render, `1` the first
 * re-render, and so on — i.e. the number of renders that completed before this
 * one. It resets to `0` each new session.
 */
export interface RenderSession {
  /** Stable id for the page view (engine lifetime). */
  sessionId: string;
  /** 0-based render index within the session; `0` is the initial render. */
  index: number;
}

/**
 * Live source of the current {@link RenderSession}, seeded by the engine at
 * its root context. Read by `@expr/query` at execution time — not subscribe
 * time — so an out-of-cycle re-query (a filter/timerange change re-executing
 * through a `switchMap`) is attributed to the render it triggers.
 */
export interface RenderSessionSource {
  /**
   * The current render, starting a new one if the engine is idle (settled).
   * Idempotent within a burst: repeated calls before the engine settles again
   * return the same render.
   */
  begin(): RenderSession;
}

/**
 * Context key for the {@link RenderSessionSource}. Seeded at the engine root
 * (identity-based, engine-level — never injected via an extend map).
 */
export const RenderSessionContext = createContextKey<RenderSessionSource>('RenderSession');
