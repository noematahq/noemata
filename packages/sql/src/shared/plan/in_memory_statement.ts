import { describeStatementPlanWork } from './in_memory_plan_work.ts';
import type { UntypedStatementPlan } from './untyped_plan.ts';

/**
 * One execution's statement plan, which the executor types against the
 * execution's inputs, with the tables it reads. The planner builds it for
 * every execution.
 */
export class InMemoryStatement {
  readonly plan: UntypedStatementPlan;
  /** The external tables the plan reads, each once, in the order of the plan's sources. */
  readonly inputs: readonly string[];

  constructor(plan: UntypedStatementPlan) {
    this.plan = plan;
    this.inputs = [...new Set(describeStatementPlanWork(plan).map(({ name }) => name))];
  }
}
