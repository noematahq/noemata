import type { InMemoryFragmentProgram } from '../plan/in_memory_fragment_program.ts';
import { UNSET_RULE_SETTINGS } from '../plan/in_memory_type_rules.ts';
import type { PlanCode } from '../plan/plan_code.ts';
import {
  NO_WITH_NAMES,
  type PlanExpr,
  type UntypedProjectionItem,
  type UntypedStatementPlan,
} from '../plan/untyped_plan.ts';

/** The parts of a statement plan that {@link rowSelectPlan} takes. */
export interface RowSelectParts {
  /** The external table the select reads. */
  readonly table: string;
  /** The records of the plan's expressions. */
  readonly code: PlanCode;
  /** The program of each fragment the plan's uses apply, by fragment index. */
  readonly fragments: readonly InMemoryFragmentProgram[];
  readonly where: PlanExpr | null;
  /** The projection items, or `null` for a bare `*`. */
  readonly items: readonly UntypedProjectionItem[] | null;
}

/**
 * The statement plan of a select without aggregation over one external
 * table, as a planner builds it for the dialect `generic` under unset rule
 * settings, for tests of the modules that read a statement plan.
 */
export function rowSelectPlan(parts: RowSelectParts): UntypedStatementPlan {
  return {
    dialect: 'generic',
    code: parts.code,
    query: {
      rows: {
        source: { external_table: { name: parts.table, alias: null } },
        with: NO_WITH_NAMES,
        array_join: null,
        where: parts.where,
        items: parts.items,
        sorts: [],
        slice: null,
      },
    },
    bindings: [],
    fragments: parts.fragments,
    settings: UNSET_RULE_SETTINGS,
    refusals: [],
  };
}
