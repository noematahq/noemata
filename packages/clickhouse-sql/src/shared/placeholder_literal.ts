import { SAFE_IDENTIFIER } from '@noemata/sql/placeholders.ts';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { clickhouseLiteralValue } from './placeholder_literal_value.ts';

/**
 * The literal node that binds `value` to a ClickHouse placeholder of
 * `typeName` (see {@link clickhouseLiteralValue}). An `Identifier` binds an
 * identifier, and safe dotted text a qualified path.
 */
export function clickhousePlaceholderLiteral(
  typeName: string,
  value: unknown,
): QueryExpressionNode | undefined {
  const literal = clickhouseLiteralValue(typeName, value);
  if (literal === undefined) {
    return undefined;
  }
  if ('identifier' in literal) {
    const name = literal.identifier;
    return q.uncached.ident(
      SAFE_IDENTIFIER.test(name) && name.includes('.') ? name.split('.') : name,
    );
  }
  if ('string' in literal) {
    return q.uncached.string(literal.string);
  }
  return 'number' in literal ? q.uncached.number(literal.number) : q.uncached.bool(literal.bool);
}
