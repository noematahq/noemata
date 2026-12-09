import { readAlertRetirement } from '@noemata/frames/shared/workflows/detection/alert_retirement.ts';
import type { WorkflowStore } from './workflow_store.ts';

/**
 * Counts of firing instances in a workflow's carried state. `firing` counts
 * instances with retirement context; `left_open` counts instances without it.
 */
export interface FiringAlertCount {
  firing: number;
  left_open: number;
}

/**
 * Counts firing instances in each workflow's carried state. Workflows whose
 * position or state cannot be read are absent from the result.
 */
export async function firingAlertCounts(
  store: WorkflowStore,
  refs: readonly string[],
): Promise<Map<string, FiringAlertCount>> {
  const read = await store.read(refs);
  const positions = read.flatMap((result) => ('error' in result ? [] : [result.success]));
  const loaded = await store.load(positions);
  const counts = new Map<string, FiringAlertCount>();
  positions.forEach((position, index) => {
    const result = loaded[index]!;
    if ('error' in result) {
      return;
    }
    const state = result.success.state;
    const retirement = state === null ? { none: {} } : readAlertRetirement(state.entries);
    counts.set(
      position.workflowRef,
      'ready' in retirement
        ? { firing: retirement.ready.firing, left_open: 0 }
        : 'unsupported' in retirement
          ? { firing: 0, left_open: retirement.unsupported.firing }
          : { firing: 0, left_open: 0 },
    );
  });
  return counts;
}
