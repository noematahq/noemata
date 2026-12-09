import type { InMemoryLiteral } from '@noemata/sql/plan/query_plan.ts';
import type { InMemoryPlanProgram } from './in_memory_plan_program.ts';

/** What one execution of a plan reads besides its tables. */
export interface InMemoryPlanExecution {
  /** The values of the plan's parameter constants, by parameter index. */
  readonly parameters: readonly InMemoryLiteral[];
  /** The compiled expressions that executions of the plan share; `null` compiles them for this execution. */
  readonly program: InMemoryPlanProgram | null;
}
