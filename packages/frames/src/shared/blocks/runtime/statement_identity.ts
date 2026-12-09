import type { StatementIdentity } from '@noemata/telemetry';
import type { FrameRuntimeRoute } from '../../db/frame_runtime_route.ts';
import type { RootFrame } from './db_runtime_context.ts';

/**
 * The identity a statement records: the frame and page of `root`, and the
 * frame of `queryFrame`, the runtime that ran it. Without a root frame in
 * scope the query frame is also the rendered frame, with no page.
 */
export function statementIdentity(
  root: RootFrame | undefined,
  queryFrame: FrameRuntimeRoute | null,
): StatementIdentity {
  const route = root === undefined ? queryFrame : root.route;
  return {
    ...(route !== null && { routeId: route.routeId, frameId: route.frameId }),
    ...(root?.pageId != null && { pageId: root.pageId }),
    ...(queryFrame !== null && {
      queryRouteId: queryFrame.routeId,
      queryFrameId: queryFrame.frameId,
      queryFrameDocumentId: queryFrame.viewSourceId,
    }),
  };
}
