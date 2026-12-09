import type { FrameInstanceNode } from '../../../../db/frame_runtime.ts';
import {
  authoredQueryNode,
  definitionQueryNode,
  type AuthoredStructuredQueryNode,
} from './authored_structured_query_node.ts';
import type { StructuredQueryDefinitionType } from './query_definition_node.ts';
import type {
  QueryDefinitionInputs,
  QueryDefinitionNodes,
  QueryDefinitionType,
} from './query_definitions.ts';

/**
 * Returns the definition node that a document of the frame built for the
 * fragment `{ [type]: input }` when the document parsed, or `undefined` when
 * `input` is not the input of a `type` fragment of those documents. An input
 * object is found by identity and SQL text by value.
 */
export function documentQueryDefinition<T extends QueryDefinitionType>(
  frame: Pick<FrameInstanceNode, 'definition' | 'contextDocuments'>,
  type: T,
  input: QueryDefinitionInputs[T],
): QueryDefinitionNodes[T] | undefined {
  if (input === null || (typeof input !== 'object' && typeof input !== 'string')) {
    return undefined;
  }
  const node = frame.definition.query(type, input);
  if (node !== undefined) {
    return node;
  }
  for (const entry of frame.contextDocuments) {
    const found = entry.document.definitionNode.query(type, input);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/**
 * Returns the node that runs the query of the expression `{ [type]: input }`:
 * the node that the definition of a document of the frame keeps, or a new
 * node for the caller to keep with `input` when no document defines it.
 */
export function documentQueryNode<T extends StructuredQueryDefinitionType>(
  frame: Pick<FrameInstanceNode, 'definition' | 'contextDocuments'>,
  type: T,
  input: QueryDefinitionInputs[T],
): AuthoredStructuredQueryNode {
  const definition = documentQueryDefinition<StructuredQueryDefinitionType>(frame, type, input);
  return definition === undefined
    ? authoredQueryNode(type, input)
    : definitionQueryNode(definition);
}
