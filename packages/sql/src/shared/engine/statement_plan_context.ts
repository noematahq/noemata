import type { InMemoryFragmentProgram } from '../plan/in_memory_fragment_program.ts';
import type { PlanCodeBuilder } from '../plan/plan_code.ts';
import type { PlanExpr } from '../plan/untyped_plan.ts';
import type { FragmentPrograms } from './fragment_programs.ts';
import type { PlanParameters } from './plan_parameters.ts';
import type { StatementReader } from './statement_reader.ts';

/** The state of one planning of a statement AST. */
export interface StatementPlanContext {
  /** The statement's records and the dialect's reading of them. */
  readonly reader: StatementReader;
  /** The keywords the dialect gave for refusing expressions in this statement. */
  readonly refusals: Set<string>;
  /** The value holes of the plan and the execution parameters that supply them. */
  readonly parameters: PlanParameters;
  /** The records of the plan's expressions. */
  readonly code: PlanCodeBuilder;
  /** The body of each scalar WITH binding planned so far, by binding index. */
  readonly bindings: PlanExpr[];
  /**
   * The program of each fragment the plan's uses apply, by fragment index:
   * a kept program once per plan, and a program of each body planned for
   * this planning (see `perExecutionFragmentUse`).
   */
  readonly fragments: InMemoryFragmentProgram[];
  /** The programs the engine keeps for the fragments of its regions. */
  readonly programs: FragmentPrograms;
  /** The number of constants planned so far, which numbers the next one. */
  constants: number;
}
