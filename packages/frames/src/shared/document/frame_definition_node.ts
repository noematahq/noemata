import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryExpressionNode, CachedQuery } from '@noemata/sql/query_node.ts';
import {
  frameParams,
  isFrameScopeParams,
  type FrameDefinition,
} from '@noemata/frames-schema/document/frame_definition.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { NodeMerge } from './definition_nodes.ts';
import { DocumentDefinitionNode } from './document_definition_node.ts';
import { materializePredicate, materializeViewDefinition } from './materialize_view_definition.ts';
import type { ViewDefinitionNode } from './view_definition_node.ts';
import { viewSemanticsText } from './view_semantics_text.ts';

/**
 * The definition node of a `*.frame.json` document: the query definition
 * nodes of its fragments, the definition tree of its view, and its
 * `scope.where`.
 */
export class FrameDefinitionNode extends DocumentDefinitionNode {
  /** The root value that {@link defineEntries} received, which {@link viewSemanticsText} reads. */
  #definition!: FrameDefinition;
  #view!: ViewDefinitionNode;
  #scopeWhere: QueryExpressionNode | undefined;
  /**
   * A cache of the text that {@link viewSemanticsText} returns. Key: none, a
   * node has one text. Bound: one string. Owner: this node.
   */
  #viewSemanticsText: string | undefined;

  constructor(cached: CachedQuery) {
    super('frame_definition', cached);
  }

  override markInterned(mark: InternedMark): void {
    super.markInterned(mark);
    mark.value(this.#view);
    mark.value(this.#scopeWhere);
  }

  /**
   * The definition tree of the frame's view. A frame that declares
   * `scope.params` has a `ParameterizedViewDefinitionNode`.
   */
  get view(): ViewDefinitionNode {
    return this.#view;
  }

  /** The frame's `scope.where` as a query node, or `undefined` for a frame without one. */
  get scopeWhere(): QueryExpressionNode | undefined {
    return this.#scopeWhere;
  }

  /**
   * The stable JSON text of the frame's `scope` and of its view without
   * presentation, built on the first read. A workflow view hash includes it.
   */
  get viewSemanticsText(): string {
    this.recordCall('viewSemanticsText', this.#viewSemanticsText !== undefined);
    return (this.#viewSemanticsText ??= viewSemanticsText(this.#definition));
  }

  /**
   * Builds the view definition and the `scope.where` node of `root`. A merge
   * keeps the base's node of each part of the view and of a `scope.where`
   * whose merged value is the base's value.
   */
  override defineEntries(root: unknown, merge: NodeMerge<FrameDefinitionNode> | null): void {
    // A document parses before schema validation, so the root is read as authored.
    this.#definition = root as FrameDefinition;
    const { scope, view } = authoredFrame(root);
    const base = merge === null ? undefined : authoredFrame(merge.baseValue);
    // A malformed `scope.params` is a schema error, and the view then has no params.
    const params = isFrameScopeParams(scope?.params) ? frameParams(this.#definition) : [];
    this.#view = materializeViewDefinition(
      this.cached,
      view,
      params,
      merge === null ? null : { view: base?.view, node: merge.base.view },
    );
    if (scope?.where === undefined) {
      this.#scopeWhere = undefined;
    } else if (merge !== null && scope.where === base?.scope?.where) {
      this.#scopeWhere = merge.base.scopeWhere;
    } else {
      this.#scopeWhere = materializePredicate(this.cached, scope.where, '/scope/where');
    }
  }
}

/** The fields of `root` as a frame authors them, or none for a root value that is no object. */
function authoredFrame(root: unknown): Partial<FrameDefinition> {
  return isPlainObject(root) ? (root as Partial<FrameDefinition>) : {};
}
