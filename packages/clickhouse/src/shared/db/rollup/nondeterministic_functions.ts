import { BARE_FUNCTIONS } from '@noemata/clickhouse-sql/artifacts/catalog.ts';
import { isNondeterministicFunction } from '@noemata/clickhouse-sql/catalog.ts';
import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import type { ClickHouseExpression } from '@noemata/clickhouse-sql/ast.ts';
import { textExpressionTree } from '@noemata/clickhouse-sql/syntax_trees.ts';
import { identifierName } from '@noemata/clickhouse-sql/text.ts';
import { walk } from '@noemata/clickhouse-sql/traverse.ts';
import { q } from '@noemata/sql/query_node.ts';

/** Functions ClickHouse calls without parentheses, all of them non-deterministic. */
const BARE = new Set(BARE_FUNCTIONS.map((name) => name.toLowerCase()));

/**
 * Returns the first call in `sql` to a function in
 * `NONDETERMINISTIC_FUNCTIONS`, or `undefined` if none is found. A
 * standalone name ClickHouse calls without parentheses also counts.
 */
export function nondeterministicCall(sql: string): string | undefined {
  let parsed: ClickHouseExpression;
  try {
    parsed = textExpressionTree(sql, q.uncached);
  } catch {
    return unparsedCall(sql);
  }
  return nondeterministicCallIn(parsed);
}

/** {@link nondeterministicCall} of a syntax tree. */
export function nondeterministicCallIn(parsed: ClickHouseExpression): string | undefined {
  const parameters = new Set<string>();
  walk(parsed, (node) => {
    if ('lambda' in node) {
      for (const parameter of node.lambda.params) {
        parameters.add(parameter);
      }
    }
  });
  let found: string | undefined;
  walk(parsed, (node) => {
    if (found !== undefined) {
      return false;
    }
    if ('raw' in node) {
      found = unparsedCall(node.raw.sql);
      return false;
    }
    if ('call' in node && isNondeterministicFunction(node.call.name)) {
      found = `${node.call.name}()`;
      return false;
    }
    if ('identifier' in node) {
      const name = identifierName(node.identifier);
      if (name !== undefined && !parameters.has(name) && isBareNondeterministic(name)) {
        found = name;
        return false;
      }
    }
    return undefined;
  });
  return found;
}

/** Whether ClickHouse calls `name` without parentheses, as a non-deterministic function. */
export function isBareNondeterministic(name: string): boolean {
  return BARE.has(name.toLowerCase());
}

/** A listed function name in text the parser cannot read, which is refused. */
function unparsedCall(sql: string): string | undefined {
  const names =
    clickhouseDialect.textFacts(q.uncached.syntax.expression(sql))?.names ?? new Set<string>();
  return [...names].find((name) => isNondeterministicFunction(name));
}
