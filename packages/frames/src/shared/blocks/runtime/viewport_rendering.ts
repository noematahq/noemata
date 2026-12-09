import { of } from 'rxjs';
import type { Context } from './context/context.ts';
import { createContextKey } from './context/context_key.ts';

/**
 * Marks a render that has a viewport behind it — something will report when a
 * node comes on screen, so `@block/lazy` may hold its child back.
 *
 * Unseeded means no viewport, and `@block/lazy` renders its child immediately.
 * That default is deliberate: a host that never mounts the element component
 * (a headless run, a bare `new Engine(…)`) would otherwise produce a tree of
 * placeholders nothing can ever flip. Failing to seed costs the deferral, which
 * is an optimisation; the opposite default would cost the content.
 *
 * Identity-based and seeded at the engine root, never through a
 * `@block/context` extend map.
 */
export const ViewportRenderingContext = createContextKey<boolean>('ViewportRendering');

/**
 * Seed {@link ViewportRenderingContext} on an engine's root context, enabling
 * `@block/lazy` deferral below it. The browser render host seeds this; headless
 * hosts rely on the unseeded default and render every lazy child up front.
 */
export function seedViewportRendering(rootContext: Context): void {
  rootContext.set(ViewportRenderingContext, of(true));
}
