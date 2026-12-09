import { of } from 'rxjs';
import type { FrameRuntime } from '../../db/frame_runtime.ts';
import {
  createTemplateRegistry,
  TEMPLATE_REGISTRY_KEY,
} from '../../templates/template_registry.ts';
import {
  FRAME_RUNTIME_KEY,
  ROOT_FRAME_KEY,
  type RootFrame,
} from '../runtime/db_runtime_context.ts';
import type { Engine } from '../runtime/engine.ts';

/**
 * Seeds the rendered route and page on the engine root. Every host calls this
 * before it renders: frame blocks inherit the root and a frame reference fails
 * without one.
 */
export function seedRootFrame(engine: Engine, root: RootFrame): void {
  engine.getRootContext().set(ROOT_FRAME_KEY, of(root));
}

/**
 * Seed a frame runtime on an engine's root context, so `useFrameRuntime()` and
 * template lookups resolve for any block in the tree without a surrounding
 * `@block/frame`.
 *
 * Frames normally seed the runtime per-subtree via `@block/frame`; this seeds
 * the *root* instead, for frameless renders that still need a runtime:
 *
 * - a notebook whose cells run raw SQL with no frame in their chain (see
 *   `PageRenderHost.standaloneRuntime`);
 * - tests/stories that render blocks directly with no `@block/frame` wrapper.
 *
 * The template registry it seeds is the one of the runtime's documents. A
 * subtree that does render `@block/frame` shadows the runtime with its
 * resolved frame and inherits `root`.
 */
export function seedRootFrameRuntime(engine: Engine, runtime: FrameRuntime, root: RootFrame): void {
  // TODO: a frame-less render (a notebook with no surrounding frame) seeds its
  // runtime imperatively at the root here. Ideally this becomes an internal-only
  // `@block/frameless` block that wraps the body and injects a standalone runtime
  // through `@block/context` — the way `@block/frame` injects a resolved one —
  // sharing the runtime-injection path with `@block/frame` instead of seeding the
  // engine root by hand.
  const context = engine.getRootContext();
  context.set(FRAME_RUNTIME_KEY, of(runtime));
  seedRootFrame(engine, root);
  context.set(
    TEMPLATE_REGISTRY_KEY,
    of(createTemplateRegistry(runtime.frame.document, runtime.frame.contextDocuments)),
  );
}
