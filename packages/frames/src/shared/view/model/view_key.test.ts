import { describe, expect, it } from 'vitest';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { valueKey } from '@noemata/sql/query_node_key.ts';
import { frameDocumentKind } from '../../document/frame_document_kind.ts';
import { FrameViews } from '../../testing/frame_views.ts';
import { TEST_VIEW_DIALECT } from '../../testing/test_view_dialect.ts';
import { documentFromDefinition } from '../../testing/document_from_definition.ts';
import { ViewInvocationNode } from './view_invocation_node.ts';
import { UNSCOPED } from './view_scope.ts';
import type { ViewNode } from './view_node.ts';

const REQUESTS: ViewDefinition = {
  tables: { requests: { table: { with: { n: { value: { expression: 'count()' } } } } } },
};

/** The view of a frame at `path` with `definition`, compiled by its own frame views. */
async function viewAt(path: string, definition: ViewDefinition = REQUESTS): Promise<ViewNode> {
  const document = documentFromDefinition(frameDocumentKind, { view: definition }, { path });
  return new FrameViews(async (name) => {
    throw new Error(`unexpected frame lookup: ${name}`);
  }, TEST_VIEW_DIALECT).view(document);
}

describe('view keys', () => {
  it('key views and what they build by their definitions, without the document path', async () => {
    const left = await viewAt('@frames/a.frame.json');
    const right = await viewAt('@frames/b.frame.json');
    const other = await viewAt('@frames/a.frame.json', {
      tables: { requests: { table: { with: { n: { value: { expression: 'sum(1)' } } } } } },
    });
    const route = (view: ViewNode) => view.parameterize(UNSCOPED);
    expect({
      view: valueKey(left) === valueKey(right),
      table: valueKey(left.relations.get('requests')) === valueKey(right.relations.get('requests')),
      parameterized: valueKey(route(left)) === valueKey(route(right)),
      invocation:
        valueKey(ViewInvocationNode.unrouted(route(left))) ===
        valueKey(ViewInvocationNode.unrouted(route(right))),
      otherDefinition: valueKey(left) === valueKey(other),
      otherRouteView: valueKey(route(left)) === valueKey(route(other)),
      otherValues:
        valueKey(ViewInvocationNode.unrouted(route(left))) ===
        valueKey(
          new ViewInvocationNode(route(left), {
            params: { id: '1' },
            frameId: 'a',
            hostFrameId: 'a',
          }),
        ),
    }).toEqual({
      view: true,
      table: true,
      parameterized: true,
      invocation: true,
      otherDefinition: false,
      otherRouteView: false,
      otherValues: false,
    });
  });
});
