import { ASTRegion } from '../ast/ast_region.ts';
import { FragmentPrograms } from '../engine/fragment_programs.ts';
import {
  planStatementAST,
  type PlannedStatement as EnginePlannedStatement,
} from '../engine/plan_statement.ts';
import {
  inMemoryExecutionRefusal,
  specializeInMemoryPlan,
} from '../plan/specialize_in_memory_plan.ts';
import type {
  InMemoryLiteral,
  InMemorySchemas,
  QueryPlan,
  StatementPlan,
} from '../plan/query_plan.ts';
import type { QueryDialect } from '../query_dialect.ts';
import { q, type QueryNode } from '../query_node.ts';

/** A plan of a statement and the execution parameters it runs with. */
export interface PlannedStatement<P = StatementPlan> {
  readonly plan: P;
  /** The value of each statement parameter the plan reads, by execution parameter index. */
  readonly parameters: readonly InMemoryLiteral[];
}

/** A planning of a statement and the values of the statement's parameters, by position. */
export interface PlannedStatementValues extends EnginePlannedStatement {
  readonly values: readonly unknown[];
}

/** The region that each planning composes its statement in and resets when it has its plan. */
const region = ASTRegion.create(false);

/**
 * Plans `root` as the in-memory engine plans a statement of `dialect`: the
 * dialect composes the statement AST of `root`, with `parameters` bound
 * beside the tree by name, and the planner over fragments plans it. Each
 * call plans without kept programs.
 */
export function planInMemory(
  root: QueryNode,
  parameters: Readonly<Record<string, unknown>>,
  dialect: QueryDialect,
): PlannedStatementValues {
  const statements = dialect.inMemoryStatements;
  try {
    using composed = dialect.ast(root, {
      region,
      levels: false,
      parameters,
      interning: q.process,
    });
    const ast = composed.statement;
    const values = [...ast.parameters];
    const planned = planStatementAST(
      statements.dialect.reader(ast, statements.settings),
      values,
      new FragmentPrograms(),
    );
    return { ...planned, values };
  } finally {
    region.reset();
  }
}

/**
 * {@link planInMemory}, specialised for `schemas` (see
 * `specializeInMemoryPlan`). The plan runs only with the returned
 * parameters.
 */
export function planInMemoryQuery(
  root: QueryNode,
  schemas: InMemorySchemas,
  parameters: Readonly<Record<string, unknown>>,
  dialect: QueryDialect,
): PlannedStatement<QueryPlan> {
  const planned = planInMemory(root, parameters, dialect);
  const { plan } = planned;
  if ('remote' in plan) {
    return { plan, parameters: planned.parameters };
  }
  const refusal = inMemoryExecutionRefusal(plan.statement, planned.parameters);
  if (refusal !== null) {
    return { plan: { remote: refusal }, parameters: planned.parameters };
  }
  const specialized = specializeInMemoryPlan(
    plan.statement,
    schemas,
    dialect.inMemoryTypeRules,
    planned.parameters,
  );
  return {
    plan: 'remote' in specialized ? specialized : { in_memory: specialized.in_memory },
    parameters: planned.parameters,
  };
}
