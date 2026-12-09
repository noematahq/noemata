import { LRUCache } from 'lru-cache';
import { decodeInMemoryPlanValue } from '@noemata/sql/plan/in_memory_plan_storage.ts';
import type { InMemoryQueryPlan } from '@noemata/sql/plan/query_plan.ts';
import type { SharedInMemoryPlanHandle } from '@noemata/sql/plan/shared_in_memory_plan.ts';
import { InMemoryBoundProgram } from './in_memory_statement_program.ts';

/**
 * One worker's cache of bound plans across tasks, which retains no task
 * tables or parameter values: the program of each plan its builder bound,
 * by plan ID, at most `maxPlans` entries and `maxBytes` of encoded plans.
 */
export class SQLWorkerPrograms {
  readonly #plans: LRUCache<string, InMemoryBoundProgram>;

  constructor(
    options: { maxPlans: number; maxBytes: number } = { maxPlans: 256, maxBytes: 8 * 1024 * 1024 },
  ) {
    this.#plans = new LRUCache({ max: options.maxPlans, maxSize: options.maxBytes });
  }

  /** The program of the bound plan `handle`. */
  bound(handle: SharedInMemoryPlanHandle): InMemoryBoundProgram {
    const existing = this.#plans.get(handle.plan_id);
    if (existing !== undefined) {
      return existing;
    }
    // Only `publishBoundInMemoryPlan` writes this storage.
    const plan = decodeInMemoryPlanValue(handle.buffer) as InMemoryQueryPlan<number>;
    const program = new InMemoryBoundProgram(plan);
    this.#plans.set(handle.plan_id, program, { size: handle.buffer.byteLength });
    return program;
  }
}
