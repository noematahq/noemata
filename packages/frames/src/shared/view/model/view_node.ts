import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import { pathToFrameDocumentId } from '@noemata/frames-store/get_frame_paths.ts';
import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import type { HostedNode, NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { ViewDefinitionNode } from '../../document/view_definition_node.ts';
import type { InlineViews } from '../resolve/resolve_view_node.ts';
import type { ViewDialect } from '../measure/view_dialect.ts';
import type { MergedDocument } from '../../document/merged_document.ts';
import { HOST_FRAME_ID, UNSCOPED, type ViewScope } from './view_scope.ts';
import { ViewInvocationNode } from './view_invocation_node.ts';
import {
  ParameterizedViewNode,
  ParameterizedViewRelationNode,
  type ViewBinding,
} from './parameterized_view_node.ts';
import { provenAncestors } from './lineage.ts';
import type { ViewRelationNode } from './view_relation_node.ts';

/** The definition a view is built from, the views it imports, and its relations. */
export interface ViewBody {
  /** The view definition of the frame document. */
  definition: ViewDefinitionNode;
  /** The view of each frame the definition imports, by import name. */
  imports: ReadonlyMap<string, ViewNode>;
  /** The enabled inline views of the resources files the frame hosts, by name. */
  inlineViews: InlineViews;
  /** The concrete relations, in declaration order: the frame's own tables, then each import's. */
  relations: ReadonlyMap<string, ViewRelationNode>;
  /**
   * The abstract relations: each has a parameter no derivation bound. No
   * block, resource, or query reads one; a `tables` map entry of an importing
   * frame binds one, and a local derivation binds a local one.
   */
  parameterizedRelations: ReadonlyMap<string, ViewRelationNode>;
}

/**
 * The bindings of a parameterized view: the host frame id, which a route
 * binds as a parameter like its param values.
 */
const ROUTE_BINDINGS: ReadonlyMap<string, ViewBinding> = new Map([
  [HOST_FRAME_ID, { placeholder: { title: 'Host frame', type: 'string' } }],
]);

/**
 * The resolved view of one frame document: its relations by name, built by
 * `resolveViewNode` for one dialect from the document's definition, the views it
 * imports, and the inline views and resources of the resources files the
 * frame hosts. A frame store builds one per frame and revision. A
 * parameterized view is the view under a route scope.
 *
 * The view node owns its parameterized views and the resources that its
 * relations build. Disposing it disposes them, and a later read that would
 * build a parameterized view throws `NodeHostDisposedError`. The frame ID,
 * the closure and the ancestors hold only strings and nodes of the body, and
 * stay readable.
 */
export class ViewNode extends QueryObjectNode<'view', ViewBody> implements HostedNode {
  /** The node host that owns the view node: the host of the frame store that resolved it. */
  readonly host: NodeHost;
  readonly document: MergedDocument<'frame_definition'>;
  readonly dialect: ViewDialect;
  /**
   * The deployment settings of the files the view was resolved from; `null`
   * when the files have no settings file, as in older revisions or checkouts
   * without project settings.
   */
  readonly settings: DeploymentSettings | null;
  /**
   * The paths the inline views and the resources of the relations were read
   * from, with the paths that a hosted resources file which failed to load
   * requested. The view has no inline view and no resource of such a file
   * until one of the paths changes. The key does not hold the paths.
   */
  readonly resourcePaths: readonly string[];
  #disposed = false;
  #frame: string | undefined;
  #closure: ReadonlyMap<string, ViewNode> | undefined;
  #ancestors: ReadonlyMap<string, readonly string[]> | undefined;
  /** See {@link unscopedInvocation}. */
  #unscopedInvocation: ViewInvocationNode | undefined;
  /** The cache of {@link parameterize}, by scope key. */
  #parameterized: Map<string, ParameterizedViewNode> | undefined;

  constructor(
    document: MergedDocument<'frame_definition'>,
    dialect: ViewDialect,
    settings: DeploymentSettings | null,
    resourcePaths: readonly string[],
    body: Omit<ViewBody, 'definition'>,
    host: NodeHost,
  ) {
    super('view', { definition: document.definitionNode.view, ...body });
    this.host = host;
    this.document = document;
    this.dialect = dialect;
    this.settings = settings;
    this.resourcePaths = resourcePaths;
    for (const relation of body.relations.values()) {
      relation.adopt(this);
    }
    for (const relation of body.parameterizedRelations.values()) {
      relation.adopt(this);
    }
  }

  /**
   * Passes the definition, the relations, the imports, the document, and the
   * kept invocation and parameterized views to `mark`.
   */
  override markInterned(mark: InternedMark): void {
    const { definition, imports, relations, parameterizedRelations } = this.body;
    mark.node(definition);
    mark.value(imports);
    mark.value(relations);
    mark.value(parameterizedRelations);
    this.document.markInterned(mark);
    mark.value(this.#closure);
    mark.value(this.#unscopedInvocation);
    mark.value(this.#parameterized);
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /**
   * Disposes the parameterized views with the relation nodes that
   * {@link parameterize} built for them, releases the unscoped invocation,
   * and disposes the resources that the relations built.
   */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#unscopedInvocation = undefined;
    const parameterized = this.#parameterized;
    this.#parameterized = undefined;
    if (parameterized !== undefined) {
      for (const view of parameterized.values()) {
        view[Symbol.dispose]();
        for (const relation of view.relations.values()) {
          relation[Symbol.dispose]();
        }
      }
    }
    for (const relation of this.relations.values()) {
      relation.releaseResources();
    }
    for (const relation of this.parameterizedRelations.values()) {
      relation.releaseResources();
    }
  }

  /** The cached builders of the document that authors the view; see `DocumentDefinitionNode.cached`. */
  get cached(): CachedQuery {
    return this.document.definitionNode.cached;
  }

  /**
   * The parameterized view of this view under `scope`: one relation node per
   * relation, each with the scope's predicates unless the relation opted out
   * of auto-scoping. Every route whose pattern has a scope of the same key
   * binds this node, and a resource a route of the pattern hosts reads its
   * relations, so the lowered relations, level scalars and table schemas are
   * built once.
   *
   * This is a cache. Its key is the scope's key, and the view node owns it.
   * Its size is the number of distinct scope shapes that route patterns and
   * hosted resources read the view under during the node's life. The entries
   * are disposed with the view node, and no entry is removed before that. An
   * edit of a frame in the view's import closure replaces the node. An edit
   * of the scope of a frame outside the closure, such as the `scope.where`
   * of an ancestor in a route's scope chain, keeps the node, adds the entry
   * of the new scope and leaves the entry of the old one, so the cache grows
   * by one entry per such edit until the node is replaced.
   * @throws {NodeHostDisposedError} for a read that would build the entry of
   *   a disposed view node.
   */
  parameterize(scope: ViewScope): ParameterizedViewNode {
    let node = this.#parameterized?.get(scope.key);
    this.recordCall('parameterize', node !== undefined);
    if (node === undefined) {
      if (this.#disposed) {
        throw new NodeHostDisposedError(`The view node of the frame ${this.frame}`);
      }
      const kept = (this.#parameterized ??= new Map());
      const relations = new Map<string, ParameterizedViewRelationNode>();
      for (const [name, relation] of this.relations) {
        relations.set(name, ParameterizedViewRelationNode.over(name, relation, scope));
      }
      node = new ParameterizedViewNode(relations, this.ancestors, ROUTE_BINDINGS, scope, this);
      kept.set(scope.key, node);
    }
    return node;
  }

  /**
   * The frame document ID of {@link document}.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * result of the first read, which depends on the document's path alone.
   * The view node owns it.
   */
  get frame(): string {
    return (this.#frame ??= pathToFrameDocumentId(this.document.path));
  }

  /**
   * The views of the import closure by frame document ID: this view, then
   * the closure of each import.
   *
   * This is a kept value of one entry without a key: the node builds the map
   * on the first read from its imports, which are fixed for its lifetime.
   * The view node owns it.
   */
  get closure(): ReadonlyMap<string, ViewNode> {
    if (this.#closure === undefined) {
      const closure = new Map<string, ViewNode>([[this.frame, this]]);
      for (const imported of this.imports.values()) {
        imported.closure.forEach((view, frame) => {
          closure.set(frame, view);
        });
      }
      this.#closure = closure;
    }
    return this.#closure;
  }

  /** See {@link ViewBody.inlineViews}. */
  get inlineViews(): InlineViews {
    return this.body.inlineViews;
  }

  /**
   * The invocation of the view under an empty scope chain, which compares no
   * param and applies no filter, and which no resource reaches. Every caller
   * of a view that no route addresses compiles against the same relations.
   *
   * This is a kept value of one entry without a key: the node builds the
   * invocation on the first read over `parameterize(UNSCOPED)`. The view
   * node owns it, and disposing the view node releases it.
   * @throws {NodeHostDisposedError} for a read that would build the
   *   invocation of a disposed view node.
   */
  unscopedInvocation(): ViewInvocationNode {
    this.recordCall('unscopedInvocation', this.#unscopedInvocation !== undefined);
    return (this.#unscopedInvocation ??= ViewInvocationNode.unrouted(this.parameterize(UNSCOPED)));
  }

  /** See {@link ViewBody.imports}. */
  get imports(): ReadonlyMap<string, ViewNode> {
    return this.body.imports;
  }

  /** See {@link ViewBody.relations}. */
  get relations(): ReadonlyMap<string, ViewRelationNode> {
    return this.body.relations;
  }

  /** See {@link ViewBody.parameterizedRelations}. */
  get parameterizedRelations(): ReadonlyMap<string, ViewRelationNode> {
    return this.body.parameterizedRelations;
  }

  /**
   * Ancestor names for each derived table, nearest first. Each ancestor has
   * the same physical table, a prefix of the derived table's WHERE, and a
   * subset of its scalars. This relation lets completion and the catalog
   * answer a fan-out from one table. Root tables have no entry.
   *
   * This is a kept value of one entry without a key: the node builds the map
   * on the first read from its relations alone. The view node owns it.
   */
  get ancestors(): ReadonlyMap<string, readonly string[]> {
    return (this.#ancestors ??= provenAncestors(this.relations));
  }

  /**
   * The definition, the imported views by import name, the inline views,
   * the relations, whose keys hold their resource sources, and the dialect
   * name. The document's path is not part of the key.
   */
  protected override keyContent(): unknown {
    const { definition, imports, inlineViews, relations: tables } = this.body;
    return [definition, imports, inlineViews, tables, this.dialect.query.name, this.settings];
  }
}
