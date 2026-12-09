import type { DBEngine } from '../../../db/db_engine.ts';
import { frameRuntime, type FrameRuntime } from '../../../db/frame_runtime.ts';
import type { WorkflowNode } from '../../workflow_node.ts';
import type { WorkflowInstanceNode } from '../../workflow_instance_node.ts';
import { workflowInstanceOf } from '../../../testing/workflow_instance.ts';

/**
 * The runtime of a run of `workflow` on `engine` without a host frame: its
 * instance on a new instance of the empty view, which a workflows file with no
 * frame at or above it runs on. A test of a run on a host frame calls
 * `frameRuntime` with the instance on the host's view instance.
 */
export function standaloneWorkflowRuntime(
  engine: DBEngine,
  workflow: WorkflowNode,
): Promise<FrameRuntime<WorkflowInstanceNode>> {
  return frameRuntime(engine, workflowInstanceOf(workflow));
}
