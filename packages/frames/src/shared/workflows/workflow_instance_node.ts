import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { HostedNode, NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { FrameInstanceNode } from '../db/frame_runtime.ts';
import type { FrameRuntimeRoute } from '../db/frame_runtime_route.ts';
import type { DocumentDefinitionNode } from '../document/document_definition_node.ts';
import type { RouteDocument } from '../document/route_document.ts';
import { STANDALONE_DOCUMENT } from '../document/standalone_document.ts';
import type { ContextDocument } from '../templates/template_registry.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { DetectionStepNode } from './detection/detection_instance_node.ts';
import type { WorkflowNode } from './workflow_node.ts';

/** The values a {@link WorkflowInstanceNode} is built from. */
export interface WorkflowInstanceBody {
  readonly workflow: WorkflowNode;
  /**
   * The view instance of the frame that hosts the workflow's file. A workflow
   * without a host frame runs on the instance of the empty view of its
   * `WorkflowRuntimeHost`, which has no host route. A workflow that code
   * builds, such as an alert retirement, runs on that instance too.
   */
  readonly view: ViewInstanceNode;
}

/**
 * One workflow on its host frame: the resolved workflow and the view instance
 * of the host frame. A `WorkflowRuntimeHost` keeps one instance per workflow
 * and builds a new one when the resolved workflow or the view instance is
 * replaced. `runWorkflow` runs an instance.
 *
 * The constructor stores the body. Each kept value is computed on its first
 * read by the function the reader passes, so this module imports no lowering
 * and no runtime module. The instance owns the kept values. Disposing it
 * releases them, and a later read that would build one throws
 * `NodeHostDisposedError`.
 */
export class WorkflowInstanceNode
  extends QueryObjectNode<'workflow_instance', WorkflowInstanceBody>
  implements FrameInstanceNode, HostedNode
{
  /** The node host that owns the instance and disposes it. */
  readonly host: NodeHost;
  #disposed = false;
  /**
   * See {@link detectStep}: the step, whose body holds its dialect, `null`
   * for an execute of steps under any dialect, or `undefined` before the
   * first read.
   */
  #detectStep: DetectionStepNode | null | undefined;
  /** See {@link workflowHash}. */
  #workflowHash: string | undefined;
  /** See {@link definitionHash}. */
  #definitionHash: string | undefined;

  constructor(workflow: WorkflowNode, view: ViewInstanceNode, host: NodeHost) {
    super('workflow_instance', { workflow, view });
    this.host = host;
  }

  /**
   * Passes the workflow, the view instance and the kept detect step to
   * `mark`. The host and the two hashes hold no node.
   */
  override markInterned(mark: InternedMark): void {
    this.body.workflow.markInterned(mark);
    mark.node(this.body.view);
    const step = this.#detectStep;
    if (step !== undefined && step !== null) {
      mark.node(step);
    }
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** Releases the kept values of the instance. */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#detectStep = undefined;
    this.#workflowHash = undefined;
    this.#definitionHash = undefined;
  }

  /** @throws {NodeHostDisposedError} when the instance is disposed. */
  static #assertLive(node: WorkflowInstanceNode): void {
    if (node.#disposed) {
      throw new NodeHostDisposedError(`The instance of the workflow ${node.body.workflow.ref}`);
    }
  }

  get workflow(): WorkflowNode {
    return this.body.workflow;
  }

  /** See {@link WorkflowInstanceBody.view}. */
  get view(): ViewInstanceNode {
    return this.body.view;
  }

  /**
   * The document that relative references of a run resolve against: the host
   * frame's document, or the standalone document without a host frame.
   */
  get document(): RouteDocument {
    const { view } = this.body;
    return view.route === null ? STANDALONE_DOCUMENT : view.view.document;
  }

  /** The definition node of {@link document}. */
  get definition(): DocumentDefinitionNode {
    return this.document.definitionNode;
  }

  /** The template documents a run reads besides {@link document}. */
  get contextDocuments(): readonly ContextDocument[] {
    return this.body.workflow.contextDocuments;
  }

  /**
   * The route identity of a run: the host frame of the workflow's file, or
   * `null` without a host frame. The store builds the record with the host
   * route of the view instance, so the workflows of one host frame read one.
   */
  get route(): FrameRuntimeRoute | null {
    return this.body.view.route?.runtimeRoute ?? null;
  }

  /** The key of a run's persisted state: the workflow ref. */
  get stateKey(): string {
    return this.body.workflow.ref;
  }

  /** A workflow run renders no page. */
  get pageId(): null {
    return null;
  }

  /** Whether a run may read local files: see {@link WorkflowNode.local}. */
  get local(): boolean {
    return this.body.workflow.local;
  }

  /**
   * The instance node of the detect step under `dialect`, which `build`
   * creates on the first read for the dialect (`detectStepOf`): the one step a
   * detection execute runs, and `null` for an execute of steps.
   *
   * This is a cache of one entry. Its key is the dialect of the step's body;
   * an execute of steps has no step under any dialect. The instance owns the
   * entry. A process runs its workflows on one engine, so the entry is built
   * once per instance. Disposing the instance releases the entry.
   * @throws {NodeHostDisposedError} for a read that would build the entry of a
   *   disposed instance.
   */
  detectStep(
    dialect: QueryDialect,
    build: (instance: WorkflowInstanceNode, dialect: QueryDialect) => DetectionStepNode | null,
  ): DetectionStepNode | null {
    const kept = this.#detectStep;
    const hit = kept === null || (kept !== undefined && kept.body.dialect === dialect);
    this.recordCall('detectStep', hit);
    if (hit) {
      return kept;
    }
    WorkflowInstanceNode.#assertLive(this);
    const step = build(this, dialect);
    this.#detectStep = step;
    return step;
  }

  /**
   * The executable fingerprint of the workflow on this host, which `compute`
   * builds on the first read (`workflowHashOf`).
   *
   * This is a cache of one entry without a key, and the instance owns it. The
   * workflow and the view instance of an instance do not change, so the entry
   * is built once per instance. Disposing the instance releases the entry.
   * @throws {NodeHostDisposedError} for a read that would compute the hash of
   *   a disposed instance.
   */
  workflowHash(compute: (instance: WorkflowInstanceNode) => string): string {
    const kept = this.#workflowHash;
    this.recordCall('workflowHash', kept !== undefined);
    if (kept !== undefined) {
      return kept;
    }
    WorkflowInstanceNode.#assertLive(this);
    return (this.#workflowHash = compute(this));
  }

  /**
   * The hash of the resolved definition and the host view's semantics, which
   * `compute` builds on the first read (`workflowDefinitionHash`).
   *
   * This is a cache of one entry without a key, and the instance owns it. The
   * workflow and the view instance of an instance do not change, so the entry
   * is built once per instance. Disposing the instance releases the entry.
   * @throws {NodeHostDisposedError} for a read that would compute the hash of
   *   a disposed instance.
   */
  definitionHash(compute: (instance: WorkflowInstanceNode) => string): string {
    const kept = this.#definitionHash;
    this.recordCall('definitionHash', kept !== undefined);
    if (kept !== undefined) {
      return kept;
    }
    WorkflowInstanceNode.#assertLive(this);
    return (this.#definitionHash = compute(this));
  }
}
