import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { q } from '@noemata/sql/query_node.ts';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { escapePointerSegment } from '@noemata/cwd/json';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { HostedNode, NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import type { ResolvedConnectorEntry } from '../connectors/connector_entry.ts';
import type { ContextDocument } from '../templates/template_registry.ts';
import { WorkflowDefinitionNode } from './workflow_definition_node.ts';
import type { WorkflowInvocationNode } from './workflow_invocation_node.ts';
import { workflowFilePath, workflowName } from './workflow_ref.ts';

/** The ref of a {@link WorkflowNode} and what the files it reads supply. */
export interface WorkflowNodeFiles {
  /** `<workspace path>#<name>`: the identity of the workflow's state, records, and errors. */
  readonly ref: string;
  /**
   * The documents that a run reads besides the host frame's document: the
   * workflows file's own document, whose definition node holds the query
   * definition nodes of the workflow's steps, and the template documents it
   * loads. The documents among them that declare templates are the
   * definition's `template_sources`, in the same order.
   */
  readonly contextDocuments: readonly ContextDocument[];
  /**
   * The resolved entries of the definition's `connector_sources`, keyed by
   * `<path>#<name>`: the entries of the store's connectors files, whose nodes
   * keep what the runs of every workflow that pins a connector share.
   */
  readonly connectors: ReadonlyMap<string, ResolvedConnectorEntry>;
}

/** The `connectors` of every workflow that pins no connector. */
const NO_CONNECTORS: ReadonlyMap<string, ResolvedConnectorEntry> = new Map();
/** The `secrets` of every workflow whose definition declares no `secret_sources`. */
const NO_SECRETS: ReadonlyMap<string, SecretDefinition> = new Map();

/**
 * One workflow resolved against the files it reads: the resolved tier of a
 * workflow. The store's workflow file cache creates one per workflow when it
 * loads the file, and loads the file again when a template, connectors, or
 * secret file it reads changes. The catalog, the publication plan and the
 * scheduler read it without a host frame; a run reads it through the
 * `WorkflowInstanceNode` that a `WorkflowRuntimeHost` builds for it. The node
 * references no instance node.
 *
 * The store disposes the node with the entry of its workflows file. Disposing
 * it releases the secrets map, and a later read that would build the map
 * throws `NodeHostDisposedError`.
 */
export class WorkflowNode implements InternedHolder, HostedNode {
  /**
   * The node host that owns the node: the host of the frame store that
   * resolved the workflows file, or the node host that built the workflow
   * for one run.
   */
  readonly host: NodeHost;
  /**
   * The definition with its template use expanded and its template sources,
   * connectors, and secrets pinned. The definition hash, the publication plan
   * and the catalog read this serialized form.
   */
  readonly definition: WorkflowDefinition;
  /** See {@link WorkflowNodeFiles.ref}. */
  readonly ref: string;
  /** See {@link WorkflowNodeFiles.contextDocuments}. */
  readonly contextDocuments: readonly ContextDocument[];
  /**
   * What the workflow executes: the definition node of its entry or of the
   * `reference` template it uses, or its invocation of a `partial` template.
   */
  readonly source: WorkflowDefinitionNode | WorkflowInvocationNode;
  /** The workspace path of the workflows file, read from {@link ref}. */
  readonly path: string;
  /** Whether the workflows file is local, which lets a run read local files. */
  readonly local: boolean;
  /**
   * See {@link WorkflowNodeFiles.connectors}. Every workflow that pins no
   * connector holds one shared empty map.
   */
  readonly connectors: ReadonlyMap<string, ResolvedConnectorEntry>;
  #disposed = false;
  /** See {@link secrets}. */
  #secrets: ReadonlyMap<string, SecretDefinition> | undefined;

  constructor(
    definition: WorkflowDefinition,
    node: WorkflowDefinitionNode | WorkflowInvocationNode,
    files: WorkflowNodeFiles,
    host: NodeHost,
  ) {
    this.host = host;
    this.definition = definition;
    this.source = node;
    this.ref = files.ref;
    this.path = workflowFilePath(files.ref);
    this.local = isLocalPath(this.path);
    this.contextDocuments = files.contextDocuments;
    this.connectors = files.connectors.size === 0 ? NO_CONNECTORS : files.connectors;
  }

  /**
   * Passes the definition node or the invocation, the documents of the
   * template sources and the nodes of the pinned connectors to `mark`.
   */
  markInterned(mark: InternedMark): void {
    mark.node(this.source);
    for (const { document } of this.contextDocuments) {
      mark.value(document);
    }
    for (const { body, parameterized } of this.connectors.values()) {
      mark.node(body);
      mark.value(parameterized);
    }
  }

  /**
   * The resolved workflow of `definition` with a new definition node for its
   * execute. For a definition that code builds, which no document declares:
   * it pins no connector.
   * @throws {TypeError} when `definition` pins a connector, whose entry this
   *   workflow would not hold.
   */
  static of(
    definition: WorkflowDefinition,
    files: Omit<WorkflowNodeFiles, 'connectors'>,
    host: NodeHost,
  ): WorkflowNode {
    const pinned = Object.keys(definition.connector_sources ?? {});
    if (pinned.length > 0) {
      throw new TypeError(
        `WorkflowNode.of: the definition of ${files.ref} pins ${pinned.join(', ')}. ` +
          'Construct the resolved workflow with the entries of its connectors.',
      );
    }
    return new WorkflowNode(
      definition,
      new WorkflowDefinitionNode(
        workflowName(files.ref),
        `/workflows/${escapePointerSegment(workflowName(files.ref))}`,
        definition,
        null,
        // No document declares the definition, so no interning table holds its nodes.
        q.uncached,
      ),
      { ...files, connectors: NO_CONNECTORS },
      host,
    );
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** Releases the secrets map. */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#secrets = undefined;
  }

  /**
   * The secret declarations pinned with the definition (`secret_sources`),
   * keyed by secret path, equal for every instance and run of this workflow.
   *
   * This is a kept value of one entry without a key: the node builds the map
   * on the first read from {@link definition} alone. The workflow node owns
   * it, and disposing the node releases it. A workflow whose definition
   * declares no `secret_sources` builds no map and reads one shared empty
   * map.
   * @throws {NodeHostDisposedError} for a read that would build the map of a
   *   disposed workflow node.
   */
  get secrets(): ReadonlyMap<string, SecretDefinition> {
    const sources = this.definition.secret_sources;
    if (sources === undefined) {
      return NO_SECRETS;
    }
    if (this.#secrets === undefined) {
      if (this.#disposed) {
        throw new NodeHostDisposedError(`The workflow node ${this.ref}`);
      }
      this.#secrets = new Map(Object.entries(sources));
    }
    return this.#secrets;
  }
}
