import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { ValidationError } from '@noemata/tinyschema';
import type { WorkflowTemplate } from '@noemata/frames-schema/templates/templates_definition.ts';
import {
  isStatefulExecute,
  normalizeWorkflowExecute,
  type AuthoredWorkflowDefinition,
  type NormalizedWorkflowExecute,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type {
  DetectionDefinition,
  ResolvedDetectionDefinition,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { EntryDefinitionNode } from '../document/entry_definition_node.ts';
import type { DetectionNode } from './detection/detection_node.ts';
import type { DetectionParts } from './detection/detection_parts.ts';
import type { DetectionSettings } from './detection/detection_runtime_settings.ts';

/**
 * The runtime settings of a definition's detection: settings the document
 * resolves, with the parts they fix, settings each run resolves, or the
 * error that building the parts raised.
 */
export type DefinitionDetectionSettings =
  | { readonly resolved: ResolvedDetectionDefinition; readonly parts: DetectionParts }
  | Extract<DetectionSettings, { perRun: unknown }>
  | { readonly error: unknown };

/**
 * The detection of a definition whose execute is a detection: its node and
 * its runtime settings, or the error that lowering either raised. A run
 * reports the error when it reads the detection.
 */
export type DefinitionDetection =
  | { readonly node: DetectionNode; readonly settings: DefinitionDetectionSettings }
  | { readonly error: unknown };

/**
 * Passes the detection node and the parts of `detection`, the kept detection
 * of a definition node or of an invocation, to `mark`. The detection node
 * passes the parts (`DetectionNode.markParts`). The resolved settings are
 * authored data.
 */
export function markDetection(
  detection: DefinitionDetection | null | undefined,
  mark: InternedMark,
): void {
  if (detection === null || detection === undefined || 'error' in detection) {
    return;
  }
  mark.node(detection.node);
  if ('parts' in detection.settings) {
    detection.node.markParts(detection.settings.parts, mark);
  }
}

/** An authored workflow: an entry of a workflows file, or the body of a workflow template. */
export type AuthoredWorkflow = AuthoredWorkflowDefinition | WorkflowTemplate;

/**
 * The schema check of one entry of a workflows file: the definition, typed as
 * the authored schema, or the error of a value that does not match it.
 */
export type AuthoredWorkflowCheck =
  { readonly definition: AuthoredWorkflowDefinition } | { readonly error: ValidationError };

/**
 * One entry of a workflows file, or the body of a workflow template. The
 * declaring document creates the node when it parses, and the constructor
 * lowers nothing. For an entry with a `use`, the store resolves the template
 * that the node's `use` names when it loads the workflow file.
 *
 * For an `execute`, the node keeps the normalized execute and the lowered
 * detection from the first read. The reader passes the function that lowers
 * the detection, so this module imports no detection code and a document that
 * is only parsed loads none. `workflow_detection_step.ts` holds the readers.
 */
export class WorkflowDefinitionNode<
  D extends AuthoredWorkflow = AuthoredWorkflow,
> extends EntryDefinitionNode<'workflow_definition', D> {
  /**
   * The node whose execute and lowered detection this node reads: the node of
   * the same entry in the base document of a merge when both hold the same
   * `execute` value, and `null` for a node that builds its own.
   */
  readonly #shared: WorkflowDefinitionNode | null;
  /** `undefined` until the first read. See {@link execute}. */
  #execute: NormalizedWorkflowExecute | null | undefined;
  /** `undefined` until the first read. See {@link detectionStep}. */
  #detectionStep: DefinitionDetection | null | undefined;
  /** See {@link build}. A private field, so that a comparison of two nodes does not compare tables. */
  readonly #build: QueryBuilder;
  /**
   * A cache of the schema check of the definition. Key: none, the node holds
   * the check of its one definition. Bound: one check. Owner: this node. A
   * merge keeps the node of an entry that the overlay leaves unchanged, with
   * a check the base document computed. The store validates only the document
   * that results from every overlay, so a load computes each check on that
   * document.
   */
  #authoredCheck: AuthoredWorkflowCheck | undefined;

  /**
   * `inherited` is the node of the same entry in the base document of a
   * merge, or `null`. A node reads the execute and the lowered detection of
   * an inherited node that holds the same `execute` value. `build` are the
   * builders of {@link build}.
   */
  constructor(
    name: string,
    pointer: string,
    definition: D,
    inherited: WorkflowDefinitionNode | null,
    build: QueryBuilder,
  ) {
    super('workflow_definition', name, pointer, definition);
    this.#build = build;
    const authored: AuthoredWorkflow = definition;
    this.#shared =
      inherited !== null &&
      !('use' in authored) &&
      WorkflowDefinitionNode.#holdsExecute(inherited, authored.execute)
        ? (inherited.#shared ?? inherited)
        : null;
  }

  /**
   * Passes the node whose detection this node reads, and the detection node
   * and the parts of the lowered detection, to `mark`. The definition, the
   * execute and the resolved settings are authored data.
   */
  override markInterned(mark: InternedMark): void {
    if (this.#shared !== null) {
      mark.node(this.#shared);
    }
    markDetection(this.#detectionStep, mark);
  }

  override get templateKind() {
    return 'workflow' as const;
  }

  /** Whether the definition of `node` holds the value `execute` as its `execute`. */
  static #holdsExecute(node: WorkflowDefinitionNode, execute: unknown): boolean {
    const authored: AuthoredWorkflow = node.body.definition;
    return !('use' in authored) && authored.execute === execute;
  }

  /**
   * The execute of `node` with the detection-variant sugar folded, built on
   * the first read. `null` for an entry with a `use`, and for a definition whose
   * `execute` is no object, which a document that parses before schema
   * validation may hold.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the definition alone. The node owns it,
   * and a node that shares the execute of its base node reads the base
   * node's entry.
   */
  static #normalizedExecute(node: WorkflowDefinitionNode): NormalizedWorkflowExecute | null {
    if (node.#shared !== null) {
      return WorkflowDefinitionNode.#normalizedExecute(node.#shared);
    }
    if (node.#execute === undefined) {
      const authored: AuthoredWorkflow = node.body.definition;
      node.#execute =
        !('use' in authored) && isPlainObject(authored.execute)
          ? normalizeWorkflowExecute(authored.execute)
          : null;
    }
    return node.#execute;
  }

  /**
   * The execute with the detection-variant sugar folded. Throws a `TypeError`
   * for an entry that names a template, because the template holds its
   * execute, and for a definition whose `execute` is no object.
   */
  get execute(): NormalizedWorkflowExecute {
    const execute = WorkflowDefinitionNode.#normalizedExecute(this);
    if (execute === null) {
      throw new TypeError(`The workflow definition "${this.name}" has no execute of its own.`);
    }
    return execute;
  }

  /**
   * The builders of the query nodes that the definition lowers to: the
   * cached builders of the document that declares the definition
   * (`DocumentDefinitionNode.cached`), so the table of the frame store holds
   * the nodes, or uncached builders for a definition that code builds for
   * one run. A node that reads the lowered detection of its base node builds
   * nothing of its own.
   */
  get build(): QueryBuilder {
    return this.#build;
  }

  /**
   * The detection lowered to query nodes, with the runtime settings that hold
   * no expression resolved, which `lower` returns for the definition's
   * detection and {@link build}. The node keeps the result of the first read, and a node that
   * shares the execute of its base node reads the base node's. `null` for an
   * execute of steps, for an entry that names a template, and for a
   * definition without an `execute` object. A template's settings may read a
   * param: a `WorkflowInvocationNode` keeps those under the params of its
   * use.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, which depends on the definition alone, and
   * `lowerDetection` of `workflow_detection_step.ts` is the one function
   * passed. The node owns the entry, or the base node whose execute it
   * shares.
   */
  detectionStep(
    lower: (detection: DetectionDefinition, build: QueryBuilder) => DefinitionDetection,
  ): DefinitionDetection | null {
    if (this.#shared !== null) {
      return this.#shared.detectionStep(lower);
    }
    this.recordCall('detectionStep', this.#detectionStep !== undefined);
    if (this.#detectionStep === undefined) {
      const execute = WorkflowDefinitionNode.#normalizedExecute(this);
      this.#detectionStep =
        execute !== null && 'detect' in execute ? lower(execute.detect, this.#build) : null;
    }
    return this.#detectionStep;
  }

  /**
   * The schema check of the definition, which `check` returns for it. The node
   * keeps the result of the first call. The reader passes the check, so this
   * module imports no schema.
   */
  authoredCheck(check: (definition: unknown) => AuthoredWorkflowCheck): AuthoredWorkflowCheck {
    this.recordCall('authoredCheck', this.#authoredCheck !== undefined);
    this.#authoredCheck ??= check(this.body.definition);
    return this.#authoredCheck;
  }

  /** Whether a run reads or writes carried state. */
  get stateful(): boolean {
    return isStatefulExecute(this.execute);
  }
}
