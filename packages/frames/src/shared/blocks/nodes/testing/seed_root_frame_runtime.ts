import type { FrameResolver, PageRuntime } from '../../../db/frame_resolver.ts';
import { Engine } from '../../runtime/engine.ts';
import type { RuntimeError } from '../../runtime/engine_errors.ts';
import type { ExpressionInstanceClass } from '../../runtime/expressions/expression_instance.ts';
import type { Reducer } from '../../runtime/reducer.ts';
import type { Registry } from '../../runtime/registry.ts';
import { seedRootFrameRuntime } from '../seed_root_frame_runtime.ts';
import { frameRuntimeResolver } from './frame_runtime_resolver.ts';

/**
 * Construct an `Engine` for tests/stories with a frame runtime seeded on
 * its root context and the runtime's page instance as the root frame, as a
 * render of the page's own route has. Defaults the resolver to one that
 * always returns `runtime`; pass `frameResolver` to load other frames by id
 * (e.g. for `@block/frame` embedding tests).
 */
export function createSeededEngine(
  runtime: PageRuntime,
  registries: { reducer: Registry<Reducer>; compiler: Registry<ExpressionInstanceClass> },
  options: { onError?: (error: RuntimeError) => void; frameResolver?: FrameResolver } = {},
): Engine {
  const engine = new Engine({
    registries,
    frameResolver: options.frameResolver ?? frameRuntimeResolver(runtime),
    ...(options.onError ? { onError: options.onError } : {}),
  });
  seedRootFrameRuntime(engine, runtime, runtime.frame);
  return engine;
}
