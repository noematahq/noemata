import type { DBEngine } from '../db/db_engine.ts';
import {
  emptyViewInstance,
  ViewInstanceNode,
  type ViewInstanceBody,
} from '../view/model/view_instance_node.ts';
import { emptyViewInvocation } from '../view/model/view_invocation_node.ts';
import {
  WorkflowRuntimeHost,
  type WorkflowHostRoutes,
  type WorkflowInstanceLease,
} from '../workflows/runtime/workflow_runtime_host.ts';
import { WorkflowInstanceNode } from '../workflows/workflow_instance_node.ts';
import type { WorkflowNode } from '../workflows/workflow_node.ts';
import { TEST_NODE_HOST } from './test_node_host.ts';

/**
 * A new instance of `workflow` on `view`, or on a new instance of the empty
 * view. For a test that runs or reads an instance and no
 * `WorkflowRuntimeHost`: nothing retires or disposes the instance.
 */
export function workflowInstanceOf(
  workflow: WorkflowNode,
  view: ViewInstanceNode = emptyViewInstance(TEST_NODE_HOST),
): WorkflowInstanceNode {
  return new WorkflowInstanceNode(workflow, view, TEST_NODE_HOST);
}

/** A lease of {@link workflowInstanceOf}, which no host retires and whose release does nothing. */
export function workflowLeaseOf(
  workflow: WorkflowNode,
  view: ViewInstanceNode = emptyViewInstance(TEST_NODE_HOST),
): WorkflowInstanceLease {
  return {
    instance: workflowInstanceOf(workflow, view),
    retired: false,
    [Symbol.dispose]: () => {},
  };
}

/**
 * A new view instance of the frame that hosts the workflows or resources
 * file at `path`, built from the host route that `routes` resolves, as a
 * `WorkflowRuntimeHost` builds one. {@link TEST_NODE_HOST} owns the instance.
 */
export async function hostViewInstance(
  routes: Pick<WorkflowHostRoutes, 'resolveHostRoute'>,
  path: string,
): Promise<ViewInstanceNode> {
  const { invocation, route } = await routes.resolveHostRoute(path);
  return new ViewInstanceNode(invocation, route, TEST_NODE_HOST);
}

/**
 * Host routes that resolve every workflows file to the host frame of `view`,
 * and that never change: for a `WorkflowRuntimeHost` over a view that a test,
 * a detection scenario or a benchmark built without a frame store. `null`
 * hosts every file on the instance of the empty view. The routes hold no
 * entry for a view node or a workflow node, so the host leases none.
 */
function fixedHostRoutes(view: ViewInstanceBody | null): WorkflowHostRoutes {
  const body = view ?? { invocation: emptyViewInvocation(), route: null };
  return {
    workflowHostFrameId: () => (view === null ? null : 'fixed'),
    resolveHostRoute: async () => body,
    holdsHostRoute: () => true,
    leaseView: () => 'unheld',
    leaseWorkflow: () => 'unheld',
    attachNodeHost: () => () => {},
  };
}

/** A runtime host on `engine` whose every workflow runs on `view` ({@link fixedHostRoutes}). */
export function fixedWorkflowRuntimeHost(
  engine: DBEngine,
  view: ViewInstanceBody | null = null,
): WorkflowRuntimeHost {
  return new WorkflowRuntimeHost(engine, fixedHostRoutes(view));
}
