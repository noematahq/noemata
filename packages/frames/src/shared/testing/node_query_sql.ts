import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryQueryExpressionNode, QueryRenderContext } from '@noemata/sql/query_node.ts';
import type { ContextSlotValue } from '@noemata/sql/query_template_slot.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type {
  LoweredQuery,
  QueryAmbientContext,
} from '../blocks/nodes/expressions/query/lower_query_expression.ts';
import { nodeQueryRun, type NodeQueryStep } from '../blocks/nodes/expressions/query/node_query.ts';
import type { DBQueryContext } from '../db/frame_runtime.ts';
import { InstanceStatement } from '../db/instance_statement.ts';

/** Lowers the node query or run `step` under `ambient`. */
export function lowerNodeQuery(
  step: NodeQueryStep,
  ambient: QueryAmbientContext,
  dialect: QueryDialect,
): LoweredQuery {
  const run = nodeQueryRun(step);
  return run.query.lower(run, ambient, dialect);
}

/**
 * The context a level whose node carries `context` compiles under in the run
 * `lowered`: the run's context of the statement level that `context` names,
 * and `context` itself for a context that names none.
 */
export function runLevelContext(
  lowered: LoweredQuery,
  context: QueryRenderContext | undefined,
): DBQueryContext | undefined {
  return context?.level === undefined ? context : lowered.context.levels?.[context.level];
}

/**
 * The query of the statement of the node query or run `step` bound with
 * `contexts`, one per level, and the run's arguments, before any level
 * resolves a window.
 */
export function stepStatement(
  step: NodeQueryStep,
  contexts: readonly ContextSlotValue[],
): QueryQueryExpressionNode {
  const run = nodeQueryRun(step);
  const statement = run.query.bindStatement(contexts, run);
  return statement instanceof InstanceStatement ? statement.query : statement;
}

/** The window {@link nodeQuerySQL} resolves level contexts against; rendering does not read it. */
const WINDOW = { start: Date.UTC(2026, 8, 17, 12), end: Date.UTC(2026, 8, 17, 12, 5) };

/**
 * The SQL of the node query or run `step` in the test dialect, and the
 * identifiers of the external tables it reads: the run's tables, then the
 * node's own.
 */
export function nodeQuerySQL(step: NodeQueryStep): { sql: string; tables: string[] } {
  const run = nodeQueryRun(step);
  const { node } = lowerNodeQuery(
    run,
    { timezone: 'UTC', roundTimerange: false, timerange: WINDOW },
    testDialect,
  );
  return {
    sql: testDialect.render(node).sql,
    tables: run.query.runWalk(run, null).tableBindings.map(([id]) => id),
  };
}
