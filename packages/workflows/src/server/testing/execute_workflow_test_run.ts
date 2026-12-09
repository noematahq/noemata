import { workflowVersion } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { workflowStoreValue, type WorkflowStore } from '../store/workflow_store.ts';
import {
  executeAdmittedWorkflow,
  type ExecuteAdmittedWorkflowOptions,
} from '../executor/execute_admitted_workflow.ts';
import type { WorkflowRunTrigger } from '../executor/workflow_run_outcome.ts';

/** Execute an isolated test occurrence without acquiring a scheduler lease. */
export async function executeWorkflowTestRun(
  options: Omit<
    ExecuteAdmittedWorkflowOptions,
    'admittedAt' | 'phaseMs' | 'position' | 'saved' | 'commit' | 'launchedBy'
  > & {
    store: WorkflowStore;
    workflowRef: string;
    trigger: WorkflowRunTrigger;
  },
) {
  const admittedAt = performance.now();
  const current = workflowStoreValue((await options.store.read([options.workflowRef]))[0]!);
  const version = workflowVersion(options.instance.workflow.definition);
  const prepared = await Promise.allSettled([
    options.store.admit([
      {
        position: current,
        occurrence: new Date(options.trigger.schedule.occurrence).toISOString(),
        version,
      },
    ]),
    options.store.load([{ ...current, state: current.version === version ? current.state : null }]),
  ]);
  const [admitted, loaded] = prepared;
  if (admitted.status === 'rejected') {
    throw admitted.reason;
  }
  if (loaded.status === 'rejected') {
    throw loaded.reason;
  }
  return executeAdmittedWorkflow({
    ...options,
    admittedAt,
    launchedBy: null,
    phaseMs: options.trigger.schedule.phaseMs,
    position: workflowStoreValue(admitted.value[0]!),
    saved: workflowStoreValue(loaded.value[0]!),
    commit: async (write) => workflowStoreValue((await options.store.commit([write]))[0]!),
  });
}
