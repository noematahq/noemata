import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { FrameParam } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewMeasureNode } from '@noemata/frames-schema/view/measure/measure_node.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import {
  ViewParameterizedTableDefinitionNode,
  type ViewImportDefinitionNode,
  type ViewLocalRelationDefinitionNode,
} from './view_relation_definition_node.ts';

/** The params of a view definition whose frame declares none. */
const NO_PARAMS: readonly FrameParam[] = [];

/** The entries of a view definition. */
export interface ViewDefinitionBody {
  /** The node of each `tables` entry by name, in authored order. */
  readonly tables: ReadonlyMap<string, ViewLocalRelationDefinitionNode>;
  /** The node of each `imports` entry by frame name, in authored order. */
  readonly imports: ReadonlyMap<string, ViewImportDefinitionNode>;
  /**
   * The JSON pointers of the stated values that match no authored form and
   * have no node. `resolveViewNode` refuses a definition that holds one.
   */
  readonly malformed: readonly string[];
}

/**
 * The view definition of a frame document: a node for each `tables` and
 * `imports` entry. The document builds the tree when it parses and reads no
 * other file. A merged document builds the tree from its merged value. The
 * tree holds the base document's node of each entry, `with` definition, and
 * field that the overlay leaves unchanged.
 */
export class ViewDefinitionNode extends QueryObjectNode<'view_definition', ViewDefinitionBody> {
  /** The measure nodes of the definition, collected on the first {@link authors} call. */
  #measures: ReadonlySet<ViewMeasureNode> | undefined;

  constructor(body: ViewDefinitionBody) {
    super('view_definition', body);
  }

  /** Passes the definition nodes of the tables and imports to `mark`. The kept measures are nodes of those. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body.tables);
    mark.value(this.body.imports);
  }

  /** See {@link ViewDefinitionBody.tables}. */
  get tables(): ReadonlyMap<string, ViewLocalRelationDefinitionNode> {
    return this.body.tables;
  }

  /** See {@link ViewDefinitionBody.imports}. */
  get imports(): ReadonlyMap<string, ViewImportDefinitionNode> {
    return this.body.imports;
  }

  /** See {@link ViewDefinitionBody.malformed}. */
  get malformed(): readonly string[] {
    return this.body.malformed;
  }

  /**
   * The route params the frame declares in `scope.params`, in declaration
   * order: none for this class, and the declared params of a
   * {@link ParameterizedViewDefinitionNode}. Route resolution reads them.
   */
  get params(): readonly FrameParam[] {
    return NO_PARAMS;
  }

  /** The entries by name. */
  protected override keyContent(): unknown {
    return this.body;
  }

  /**
   * Whether a `with` map of the definition holds `measure`.
   *
   * The set of the definition's measure nodes is a kept value of one entry
   * without a key: the node collects it on the first call from its body
   * alone. The view definition node owns it.
   */
  authors(measure: ViewMeasureNode): boolean {
    this.recordCall('authors', this.#measures !== undefined);
    return (this.#measures ??= definitionMeasures(this.body)).has(measure);
  }
}

/**
 * The view definition of a frame that declares route params in `scope.params`.
 * The view's tables compare each param's column with the value a route binds.
 */
export class ParameterizedViewDefinitionNode extends ViewDefinitionNode {
  readonly #params: readonly FrameParam[];

  constructor(body: ViewDefinitionBody, params: readonly FrameParam[]) {
    super(body);
    this.#params = params;
  }

  /** The declared route params, in declaration order. */
  override get params(): readonly FrameParam[] {
    return this.#params;
  }

  /** The entries by name and the declared params. */
  protected override keyContent(): unknown {
    return [this.body, this.params];
  }
}

/** The measure nodes in the `with` maps of `definition`. */
function definitionMeasures(definition: ViewDefinitionBody): ReadonlySet<ViewMeasureNode> {
  const measures = new Set<ViewMeasureNode>();
  for (const relation of [...definition.tables.values(), ...definition.imports.values()]) {
    const source =
      relation instanceof ViewParameterizedTableDefinitionNode ? relation.body.table : relation;
    for (const scalar of source.body.scalars?.definitions.values() ?? []) {
      if ('measure' in scalar) {
        measures.add(scalar.measure);
      }
    }
  }
  return measures;
}
