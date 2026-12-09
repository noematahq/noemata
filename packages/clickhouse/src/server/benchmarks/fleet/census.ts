import type { Session } from 'node:inspector/promises';
import { AlertMachine } from '@noemata/frames/shared/workflows/detection/alert_machine.ts';
import {
  DetectionInstanceNode,
  DetectionStepNode,
} from '@noemata/frames/shared/workflows/detection/detection_instance_node.ts';
import { WorkflowInstanceNode } from '@noemata/frames/shared/workflows/workflow_instance_node.ts';
import { WorkflowDefinitionNode } from '@noemata/frames/shared/workflows/workflow_definition_node.ts';
import { SharedInMemoryPlan } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { QueryTemplate } from '@noemata/sql/query_template.ts';
import { KeptStatement } from '@noemata/sql/kept_statement.ts';
import { PreparedStatement } from '@noemata/frames/shared/db/prepared_statement.ts';
import { queryObjects } from './query_objects.ts';

/** The classes whose live instances `--census` counts, by report name. */
const CLASSES = {
  QueryTemplate,
  SharedInMemoryPlan,
  WorkflowDefinitionNode,
  WorkflowInstanceNode,
  DetectionStepNode,
  DetectionInstanceNode,
  AlertMachine,
  PreparedStatement,
  KeptStatement,
} as const;

export type CensusClass = keyof typeof CLASSES;

export interface Census {
  /** Live instances of each class in {@link CLASSES}, subclasses included; `null` without `--census`. */
  counts: Record<CensusClass, number> | null;
  /** Distinct buffers held by live {@link SharedInMemoryPlan}s, and their bytes. */
  planBuffers: { count: number; bytes: number };
}

/** Sums the distinct plan buffers of the queried `SharedInMemoryPlan` array. */
const PLAN_BUFFERS = `function () {
  const buffers = new Set(this.map((plan) => plan.handle.buffer));
  let bytes = 0;
  for (const buffer of buffers) {
    bytes += buffer.byteLength;
  }
  return { count: this.length, buffers: buffers.size, bytes };
}`;

/**
 * Measures the live plan buffers and, when `counts` is set, the live
 * instances of each class in {@link CLASSES} ({@link queryObjects}), which
 * takes about 8 s per class at 1 GiB of heap.
 */
export async function takeCensus(session: Session, counts: boolean): Promise<Census> {
  const plans = await queryObjects<{ count: number; buffers: number; bytes: number }>(
    session,
    SharedInMemoryPlan.prototype,
    PLAN_BUFFERS,
  );
  let instances: Census['counts'] = null;
  if (counts) {
    instances = {} as Record<CensusClass, number>;
    for (const name of Object.keys(CLASSES) as CensusClass[]) {
      instances[name] =
        name === 'SharedInMemoryPlan'
          ? plans.count
          : (
              await queryObjects<{ count: number }>(
                session,
                CLASSES[name].prototype,
                'function () { return { count: this.length }; }',
              )
            ).count;
    }
  }
  return { counts: instances, planBuffers: { count: plans.buffers, bytes: plans.bytes } };
}
