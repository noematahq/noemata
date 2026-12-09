import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { FrameSettings } from '@noemata/frames-schema/document/frame_settings.ts';
import { pathToFrameDocumentId } from '@noemata/frames-store/get_frame_paths.ts';
import { frameRuntimeRoute } from '../db/frame_runtime_route.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import type { FileFrame } from '../store/file_frame.ts';
import { makeResolver } from '../document/frame_document_resolver.ts';
import type { ViewNode } from '../view/model/view_node.ts';
import { ViewInstanceNode, type ViewInstanceRoute } from '../view/model/view_instance_node.ts';
import { ViewInvocationNode } from '../view/model/view_invocation_node.ts';
import { NO_INVOCATION_VALUES, UNSCOPED } from '../view/model/view_scope.ts';
import type { ViewDialect } from '../view/measure/view_dialect.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { hostViewHash } from '../workflows/workflow_view_hash.ts';
import { FrameViews } from './frame_views.ts';
import { TEST_VIEW_DIALECT } from './test_view_dialect.ts';
import { TEST_NODE_HOST } from './test_node_host.ts';

/**
 * The view instance of the host frame `frameDocumentId` whose compiled view is
 * `view`, with the unscoped parameterized view, `settings`, and no descendant
 * routes.
 */
export function workflowHostOf(options: {
  frameDocumentId: string;
  view: ViewNode;
  settings?: FrameSettings;
}): ViewInstanceNode {
  const { frameDocumentId, view } = options;
  const invocation = new ViewInvocationNode(view.parameterize(UNSCOPED), NO_INVOCATION_VALUES);
  return new ViewInstanceNode(
    invocation,
    hostRouteOf(
      {
        frameDocumentId,
        routeId: frameDocumentId,
        matchedPath: frameDocumentId,
        frameId: frameDocumentId,
      },
      invocation,
      options.settings,
    ),
    TEST_NODE_HOST,
  );
}

/**
 * The host route of `fileFrame` with `settings` and no descendant routes, for
 * a view instance of `invocation`, which binds no host frame ID
 * (`NO_INVOCATION_VALUES`). The route identity and the view hash are the ones
 * the store builds for the host route.
 */
export function hostRouteOf(
  fileFrame: FileFrame,
  invocation: ViewInvocationNode,
  settings: FrameSettings = {},
): ViewInstanceRoute {
  return {
    fileFrame,
    runtimeRoute: frameRuntimeRoute({
      routeId: fileFrame.routeId,
      frameId: fileFrame.frameId,
      hostFrameId: NO_INVOCATION_VALUES.hostFrameId,
      viewSourceId: fileFrame.frameDocumentId,
    }),
    settings,
    descendants: [],
    viewHash: hostViewHash(invocation, fileFrame.frameDocumentId),
  };
}

/**
 * Builds the view instance of a host frame from frame definitions keyed by
 * workspace path, with its view built for `dialect`.
 */
export async function testWorkflowView(
  frameDocumentId: string,
  files: Readonly<Record<string, FrameDefinition>>,
  dialect: ViewDialect = TEST_VIEW_DIALECT,
): Promise<ViewInstanceNode> {
  const documents = new Map(
    Object.entries(files).map(([path, definition]) => [
      pathToFrameDocumentId(path),
      documentFromDefinition(frameDocumentKind, definition, { path }),
    ]),
  );
  const resolve = makeResolver(documents);
  const document = await resolve(frameDocumentId);
  const view = await new FrameViews(resolve, dialect).view(document);
  return workflowHostOf({ frameDocumentId, view });
}
