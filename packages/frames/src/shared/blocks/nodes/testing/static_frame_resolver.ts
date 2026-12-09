import { EMPTY, of } from 'rxjs';
import { createMockCommandRunner } from '../../../commands/testing/mock_command_runner.ts';
import {
  noRouteResolvePage,
  type FrameResolver,
  type PageRuntime,
} from '../../../db/frame_resolver.ts';
import { fixedPageRuntimeLease } from './frame_runtime_resolver.ts';

/**
 * Wrap a bare `resolve` into a {@link FrameResolver} with a constant revision
 * signal — for tests/fixtures that resolve frames (often by id) but never
 * hot-reload. `@block/frame` requires `revision$`; a fixed resolver never ticks
 * it. For the common "always one runtime" case prefer `frameRuntimeResolver`.
 * No node host retires the runtimes that `resolve` returns, so releasing
 * their leases does nothing.
 */
export function staticFrameResolver(
  resolve: (routeId: string, params?: Record<string, string>) => Promise<PageRuntime>,
): FrameResolver {
  return {
    resolve: async (routeId, params) => fixedPageRuntimeLease(await resolve(routeId, params)),
    resolvePage: noRouteResolvePage,
    commands: createMockCommandRunner(),
    revision$: () => of(0),
    fileChanges$: EMPTY,
  };
}
