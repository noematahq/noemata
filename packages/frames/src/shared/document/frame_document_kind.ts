import { dataContext, declarationContext } from './authored_context.ts';
import { documentKind } from './document_kinds.ts';
import { FrameDefinitionNode } from './frame_definition_node.ts';
import { viewContext } from './frame_reference_materialization.ts';

/** A frame declares a view, a scope, and settings; none of them holds blocks or expressions. */
const frameContext = declarationContext({
  view: viewContext,
  scope: dataContext,
  settings: dataContext,
  provenance: dataContext,
});

/**
 * The file kind of `*.frame.json`. A document of the kind builds a
 * `FrameDefinitionNode`, which holds the definition tree of the frame's view,
 * its `scope.where` node and the text of the view's query semantics.
 */
export const frameDocumentKind = documentKind({
  kind: 'frame_definition',
  rootContext: frameContext,
  entriesKey: null,
  definitionNode: (cached) => new FrameDefinitionNode(cached),
});
