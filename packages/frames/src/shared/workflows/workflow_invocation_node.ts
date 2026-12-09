import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type { NormalizedWorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { ParameterizedWorkflowDefinitionNode } from './parameterized_workflow_definition_node.ts';
import { markDetection, type DefinitionDetection } from './workflow_definition_node.ts';

/** The values a {@link WorkflowInvocationNode} is built from. */
export interface WorkflowInvocationBody {
  /** The template that every invocation of it shares. */
  readonly template: ParameterizedWorkflowDefinitionNode;
  /** The param values of the use, with the template's defaults applied. */
  readonly params: Readonly<Record<string, unknown>>;
}

/**
 * One workflow's use of a `partial` workflow template: the template node and
 * the param values. It reads as the template's definition, and no copy of
 * the execute or of the detection node is built. The store creates one
 * invocation per workflow when it loads the workflow file, so the invocation
 * keeps what depends on the params of that workflow: the settings of a
 * detection that read a param, and the parts those settings fix. The reader
 * passes the function that resolves them, so this module imports no detection
 * code. `workflow_detection_step.ts` holds the readers.
 */
export class WorkflowInvocationNode extends QueryObjectNode<
  'workflow_invocation',
  WorkflowInvocationBody
> {
  /** `undefined` until the first read. See {@link detectionStep}. */
  #detectionStep: DefinitionDetection | null | undefined;

  constructor(
    template: ParameterizedWorkflowDefinitionNode,
    params: Readonly<Record<string, unknown>>,
  ) {
    super('workflow_invocation', { template, params });
  }

  /** Passes the template and the kept detection to `mark`. The params are authored data. */
  override markInterned(mark: InternedMark): void {
    mark.node(this.body.template);
    markDetection(this.#detectionStep, mark);
  }

  /**
   * The template's detection with its runtime settings resolved under
   * {@link params}, which `resolve` returns for the invocation, or `null` for
   * an execute of steps.
   *
   * This is a kept value of one entry without a key: the invocation keeps
   * the first result, which depends on its template and params alone, and
   * `invocationDetection` of `workflow_detection_step.ts` is the one function
   * passed. The invocation owns the entry.
   */
  detectionStep(
    resolve: (invocation: WorkflowInvocationNode) => DefinitionDetection | null,
  ): DefinitionDetection | null {
    this.recordCall('detectionStep', this.#detectionStep !== undefined);
    if (this.#detectionStep === undefined) {
      this.#detectionStep = resolve(this);
    }
    return this.#detectionStep;
  }

  /** The builders of the template's definition; see `WorkflowDefinitionNode.build`. */
  get build(): QueryBuilder {
    return this.body.template.definition.build;
  }

  /** See {@link WorkflowInvocationBody.template}. */
  get template(): ParameterizedWorkflowDefinitionNode {
    return this.body.template;
  }

  /** See {@link WorkflowInvocationBody.params}. */
  get params(): Readonly<Record<string, unknown>> {
    return this.body.params;
  }

  /** The template's execute with the detection-variant sugar folded. */
  get execute(): NormalizedWorkflowExecute {
    return this.body.template.definition.execute;
  }

  /** Whether a run reads or writes carried state. */
  get stateful(): boolean {
    return this.body.template.definition.stateful;
  }
}
