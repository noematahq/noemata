import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import {
  createQueryDefinition,
  isQueryDefinitionType,
  readsQueryDefinition,
  type AnyQueryDefinitionNode,
  type QueryDefinitionNodes,
  type QueryDefinitionType,
} from '../blocks/nodes/expressions/query/query_definitions.ts';
import type { QueryDefinitionFragment } from '../blocks/nodes/expressions/query/query_definition_node.ts';
import type { ConnectorTemplateNode } from '../connectors/parameterized_connector_definition_node.ts';
import type { ResourceTemplateNode } from '../db/resources/parameterized_resource_definition_node.ts';
import type { WorkflowTemplateNode } from '../workflows/parameterized_workflow_definition_node.ts';
import type { NodeMerge } from './definition_nodes.ts';
import type { DocumentSchemaCheck, SchemaValidator } from './document_schema_check.ts';

/**
 * Query definition nodes by expression type, and then by the input of the
 * fragment: the input object, or the SQL text of a string-form query. Two
 * fragments of one type with the same SQL text read one node.
 */
type QueryDefinitions = Map<string, Map<unknown, AnyQueryDefinitionNode>>;

/** The kind of the definition node of each file kind. `document_definition` is a file kind without a class of its own. */
export type DocumentDefinitionKind =
  | 'document_definition'
  | 'frame_definition'
  | 'page_definition'
  | 'resources_file_definition'
  | 'connectors_file_definition'
  | 'workflows_file_definition'
  | 'templates_file_definition';

/**
 * The definition node of one document, which holds every definition node the
 * document builds: the query definition node of each fragment whose compiler
 * runs a query, and in the subclass of a file kind the nodes of the file's
 * entries and templates.
 *
 * The document that owns the node fills it while the document parses or
 * merges: {@link define} for each fragment and {@link defineEntries} for the
 * root value of a parse, {@link adopt} and {@link defineEntries} for a merge.
 * Evaluations and file loads read it afterwards. A definition node keeps the
 * facts that its first read computes.
 */
export class DocumentDefinitionNode extends QueryObjectNode<
  DocumentDefinitionKind,
  ReadonlyMap<string, ReadonlyMap<unknown, AnyQueryDefinitionNode>>
> {
  /**
   * A cache of the schema checks of the document's value. Key: the validator
   * of a schema. Bound: one check for each schema that the validation layer
   * checks the document against, which is one schema per file kind. Owner:
   * this node. An edit of the file builds a new document and a new node. The
   * map is created with the first check.
   */
  #schemaChecks: Map<SchemaValidator, DocumentSchemaCheck> | undefined;
  /** See {@link cached}. A private field, so that a comparison of two nodes does not compare tables. */
  readonly #cached: CachedQuery | null;

  /**
   * `cached` are the cached builders of the interning table of the frame
   * store that loads the document. `null` for a document that no evaluation
   * reads and that builds no query node: a notebook cell or a secret.
   */
  constructor(kind: DocumentDefinitionKind, cached: CachedQuery | null) {
    super(kind, new Map());
    this.#cached = cached;
  }

  /**
   * Passes the query definition node of each fragment to `mark`. A subclass
   * passes its entry and template nodes too.
   */
  override markInterned(mark: InternedMark): void {
    for (const byInput of this.body.values()) {
      for (const node of byInput.values()) {
        mark.node(node);
      }
    }
  }

  /**
   * The cached builders of the interning table that holds the query nodes
   * built on behalf of the document: the table of the frame store that loads
   * it. The definition nodes of the document build with them, and so do the
   * nodes that a view resolves from the document. Throws for the document of
   * a notebook cell or a secret.
   */
  get cached(): CachedQuery {
    if (this.#cached === null) {
      throw new TypeError('The document of a notebook cell or a secret builds no query node.');
    }
    return this.#cached;
  }

  /**
   * The structural validity and the source diagnostics of the document's
   * value under `validator`, which `compute` returns. The node keeps the
   * result of the first call for each validator. The validation layer
   * supplies `compute` to retain its diagnostic formatting.
   */
  schemaCheck(validator: SchemaValidator, compute: () => DocumentSchemaCheck): DocumentSchemaCheck {
    this.#schemaChecks ??= new Map();
    let check = this.#schemaChecks.get(validator);
    this.recordCall('schemaCheck', check !== undefined);
    if (check === undefined) {
      check = compute();
      this.#schemaChecks.set(validator, check);
    }
    return check;
  }

  /**
   * The node of each resource template the document declares, by name, or
   * `undefined` for a file kind that builds no node for resource templates.
   * A reader of a `use` takes the template's node from the definition node of
   * the document that declares the template, whichever file kind it has.
   */
  get resourceTemplates(): ReadonlyMap<string, ResourceTemplateNode> | undefined {
    return undefined;
  }

  /** The node of each connector template the document declares, as {@link resourceTemplates}. */
  get connectorTemplates(): ReadonlyMap<string, ConnectorTemplateNode> | undefined {
    return undefined;
  }

  /** The node of each workflow template the document declares, as {@link resourceTemplates}. */
  get workflowTemplates(): ReadonlyMap<string, WorkflowTemplateNode> | undefined {
    return undefined;
  }

  /**
   * The node of the fragment `{ [type]: input }`, or `undefined` when `input`
   * is not the input of a `type` fragment of the document. An input object is
   * found by identity and SQL text by value.
   */
  query<T extends QueryDefinitionType>(
    type: T,
    input: object | string,
  ): QueryDefinitionNodes[T] | undefined {
    // `define` and `adopt` hold a node under `type` only when it was created for `type`.
    return this.body.get(type)?.get(input) as QueryDefinitionNodes[T] | undefined;
  }

  /**
   * Builds the node of `fragment`, a fragment `{ [type]: input }`, when the
   * compiler of `type` runs a query and an evaluation looks the node up by
   * `input`: an input object, or the SQL text of a query expression. The
   * document calls it for each fragment it parses. The node stores
   * `fragment`, which is authored JSON that the schema has not checked.
   */
  define(type: string, fragment: QueryDefinitionFragment): void {
    const input = fragment[type];
    if (
      isQueryDefinitionType(type) &&
      readsQueryDefinition(type, input) &&
      // Fragments with the same SQL text keep the node of the first.
      (typeof input !== 'string' || this.body.get(type)?.get(input) === undefined)
    ) {
      DocumentDefinitionNode.#hold(
        this,
        type,
        input,
        createQueryDefinition(type, fragment, this.cached),
      );
    }
  }

  /**
   * Holds the node that `base` or `overlay` built for the fragment
   * `{ [type]: input }`, when one of them did. A merged document calls it for
   * each fragment of the merge.
   */
  adopt(
    type: string,
    input: unknown,
    base: DocumentDefinitionNode,
    overlay: DocumentDefinitionNode,
  ): void {
    const node = base.body.get(type)?.get(input) ?? overlay.body.get(type)?.get(input);
    if (node !== undefined) {
      DocumentDefinitionNode.#hold(this, type, input, node);
    }
  }

  /**
   * Builds the nodes of the entries and templates of `root`, the parsed or
   * merged value of the document. The document calls it once, with the root
   * value of a parse or with the merged value. A merge keeps the base's node
   * of each entry and template that `root` takes unchanged from the
   * base. A file kind without entry or template nodes builds none.
   */
  defineEntries(_root: unknown, _merge: NodeMerge<DocumentDefinitionNode> | null): void {}

  /** Records `node` as the query definition of `input` of `type` in the body of `document`. */
  static #hold(
    document: DocumentDefinitionNode,
    type: string,
    input: unknown,
    node: AnyQueryDefinitionNode,
  ): void {
    // The body is the map the document created. Only `define` and `adopt` write to it.
    const queries = document.body as QueryDefinitions;
    let byInput = queries.get(type);
    if (byInput === undefined) {
      byInput = new Map();
      queries.set(type, byInput);
    }
    byInput.set(input, node);
  }
}
