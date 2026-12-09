import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { Table } from '@noemata/table/table.ts';
import type { EmitChildPlan } from './emit_plan.ts';
import type { EffectEmitRecord, TriggerContextValue } from './trigger_context.ts';

export type EmitIdentity = Pick<
  TriggerContextValue,
  | 'runId'
  | 'stepIndex'
  | 'workflowRef'
  | 'workflowTitle'
  | 'intervalMs'
  | 'workflowHash'
  | 'workflowFrame'
>;

/** Columnar emission instructions with the occurrence defaults pinned at submission. */
export interface EmitProjection {
  children: readonly EmitChildPlan[];
  projected: Table;
  identity: EmitIdentity;
  defaults: { defaultTime: number; defaultStart: number; occurrence: string | null };
}

export type EmitBatch = { records: EffectEmitRecord[] } | { projection: EmitProjection };

export function createEmitProjection(
  children: readonly EmitChildPlan[],
  projected: Table,
  identity: EmitIdentity,
  timerange: Timerange | undefined,
): EmitProjection {
  const defaultTime = timerange?.end ?? Date.now();
  return {
    children,
    projected,
    identity: {
      runId: identity.runId,
      stepIndex: identity.stepIndex,
      workflowRef: identity.workflowRef,
      workflowTitle: identity.workflowTitle,
      intervalMs: identity.intervalMs,
      workflowHash: identity.workflowHash,
      workflowFrame: identity.workflowFrame,
    },
    defaults: {
      defaultTime,
      defaultStart: timerange?.start ?? defaultTime,
      occurrence: timerange ? new Date(timerange.end).toISOString() : null,
    },
  };
}
