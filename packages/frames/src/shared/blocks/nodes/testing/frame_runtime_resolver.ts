import { EMPTY, of } from 'rxjs';
import type { CommandRunner } from '../../../commands/command_runner.ts';
import { createMockCommandRunner } from '../../../commands/testing/mock_command_runner.ts';
import {
  noRouteResolvePage,
  type FrameResolver,
  type PageRuntime,
  type PageRuntimeLease,
} from '../../../db/frame_resolver.ts';
import type { FrameRuntimeRoute } from '../../../db/frame_runtime_route.ts';
import { PageInstanceNode, type PageInstanceBody } from '../../../document/page_instance_node.ts';

/**
 * The lease of a runtime that no node host retires, such as the fixed runtime
 * of a test or a story. Releasing it does nothing.
 */
export function fixedPageRuntimeLease(runtime: PageRuntime): PageRuntimeLease {
  return { runtime, [Symbol.dispose]: () => {} };
}

/**
 * Returns a resolver for a fixed runtime. It ignores the route. A render
 * seeds `params` into its context when the test gives any, and the params of
 * the runtime's page otherwise. Tests can reload by replacing the resolver.
 * `commands` defaults to a runner whose runs error.
 */
export function frameRuntimeResolver(
  runtime: PageRuntime,
  params: Record<string, string> | null = null,
  commands: CommandRunner = createMockCommandRunner(),
): FrameResolver {
  const resolved = params === null ? runtime : pageRuntimeWith(runtime, { params });
  return {
    resolve: async () => fixedPageRuntimeLease(resolved),
    resolvePage: noRouteResolvePage,
    commands,
    // A fixed runtime never changes on disk; a test drives a reload by swapping
    // the resolver.
    revision$: () => of(0),
    fileChanges$: EMPTY,
  };
}

/**
 * `runtime` over a new page instance with `facts` in place of the same facts
 * of the runtime's page: what a store resolves for a route with other params,
 * settings or files than the test's fixed runtime states.
 */
export function pageRuntimeWith(
  runtime: PageRuntime,
  facts: Partial<Pick<PageInstanceBody<FrameRuntimeRoute | null>, 'params' | 'settings' | 'local'>>,
): PageRuntime {
  return {
    engine: runtime.engine,
    frame: new PageInstanceNode({ ...runtime.frame.body, ...facts }, runtime.frame.host),
  };
}
