import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import type { CompiledStatement } from '../compile_statement.ts';
import { NO_COMPILE_RESOURCES } from '../compile_resources.ts';

/**
 * The compiled statement of `node`, with `parameters` as the values of the
 * compile, no reads, and `interning` as the table of the compile.
 */
export function compiledStatementOf(
  node: QueryNode,
  parameters: Readonly<Record<string, unknown>> = {},
  interning: QueryInterningTable = q.process,
): CompiledStatement {
  return { node, parameters, interning, resources: NO_COMPILE_RESOURCES, reads: null };
}
