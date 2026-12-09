import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import {
  DETECT_TYPE,
  type DetectionDefinition,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { WorkflowBranches } from '@noemata/frames-schema/workflows/workflow_then.ts';
import type { WorkflowInstanceNode } from '../workflow_instance_node.ts';

/** The input of the internal `@expr/detect` node. */
export interface DetectNodeInput {
  /** The instance of the workflow on the run's host, which keeps the detect step. */
  instance: WorkflowInstanceNode;
  /** The detection of the workflow of {@link instance}. */
  detection: DetectionDefinition;
  /** The connections evaluated over the detector output; empty without any. */
  then: WorkflowBranches;
}

/**
 * The internal detect node the fold wraps in its one `@expr/step`. Never
 * authorable: absent from the `Expression` union and every schema, and
 * registered only by `createWorkflowRegistries`.
 */
export function detectNode(input: DetectNodeInput): Expression {
  const type: string = DETECT_TYPE;
  return { [type]: input } as Expression;
}
