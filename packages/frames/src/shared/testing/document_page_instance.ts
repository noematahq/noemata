import type { FrameRuntimeRoute } from '../db/frame_runtime_route.ts';
import { pageIdOf, PageInstanceNode } from '../document/page_instance_node.ts';
import type { RouteDocument } from '../document/route_document.ts';
import type { ContextDocument } from '../templates/template_registry.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { TEST_NODE_HOST } from './test_node_host.ts';

/**
 * The page instance of `document` for a test that resolves no route chain:
 * the settings and the local flag are the document's own, and the page ID is
 * the document's when it is a page. {@link TEST_NODE_HOST} owns the instance.
 */
export function documentPageInstance<R extends FrameRuntimeRoute | null>(body: {
  document: RouteDocument;
  view: ViewInstanceNode;
  contextDocuments: readonly ContextDocument[];
  route: R;
  stateKey: string;
  params: Readonly<Record<string, string>>;
}): PageInstanceNode<R> {
  const { document } = body;
  return new PageInstanceNode(
    {
      document,
      view: body.view,
      contextDocuments: body.contextDocuments,
      route: body.route,
      stateKey: body.stateKey,
      params: body.params,
      settings: document.definition.settings ?? {},
      local: document.local,
      pageId: pageIdOf(document),
    },
    TEST_NODE_HOST,
  );
}
