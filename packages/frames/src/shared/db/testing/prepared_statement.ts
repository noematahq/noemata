import type { ViewCompiledQuery } from '../view_compiler.ts';
import { MOCK_COMPILER } from '../../blocks/nodes/testing/create_mock_db_runtime.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';
import { emptyViewInstance } from '../../view/model/view_instance_node.ts';
import { CompileReads } from '../compile_reads.ts';
import type { PlanDriver } from '../engine_plan.ts';
import type { ExecutionRegions } from '../execution_regions.ts';
import { PreparedStatement } from '../prepared_statement.ts';

/**
 * The prepared statement of `compiled`, a compile in a store's table, as if
 * a compile against an empty view instance under an empty root context had
 * made it: its reads hold the unbounded root level and nothing else, so no
 * position of the statement is an occurrence hole.
 */
export function preparedStatementOf(
  driver: PlanDriver,
  compiled: ViewCompiledQuery,
  regions: ExecutionRegions,
): PreparedStatement {
  const instance = emptyViewInstance(TEST_NODE_HOST);
  const plan = MOCK_COMPILER.planCompilation(instance, {});
  plan.level(plan.root, true);
  return PreparedStatement.prepare(
    { driver, compiler: MOCK_COMPILER, regions },
    compiled,
    CompileReads.of(plan)!,
    instance,
    new Set(),
  );
}
