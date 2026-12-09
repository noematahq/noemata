import { frameRuntimeRoute } from '../../../db/frame_runtime_route.ts';
import type { RootFrame } from '../../runtime/db_runtime_context.ts';

/** A root frame for a shared route whose ids all equal `frameId`. */
export function testRootFrame(frameId: string): RootFrame {
  return {
    route: frameRuntimeRoute({
      routeId: frameId,
      frameId,
      hostFrameId: frameId,
      viewSourceId: frameId,
    }),
    pageId: null,
    local: false,
  };
}
