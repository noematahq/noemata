import { q, type QueryBuilder, type QueryNode } from './query_node.ts';
import type { QueryParser } from './query_parser.ts';
import { TableExpressionTextError } from './table_expression_text_error.ts';

/** Whether authored `from` text names a table or calls a table function. */
export type TableExpressionTextKind = 'name' | 'call';

/**
 * Classifies `text` as a table name or table function call using `parser`.
 * An `Identifier` placeholder, such as `default.{source:Identifier}`, can be
 * part of a table name. Throws {@link TableExpressionTextError} for other
 * text, including statements, aliases, and `FINAL`.
 *
 * The text is read through the relation leaf that `build` returns for it.
 * With the builders of the table that holds the `from` string of a
 * structured query, a repeated classification reuses the reading of the
 * interned syntax.
 */
export function tableExpressionTextKind(
  text: string,
  parser: QueryParser,
  build: QueryBuilder,
): TableExpressionTextKind {
  const kind = relationKind(build.syntax.relation(text).parseRelation(parser.context));
  if (kind !== undefined) {
    return kind;
  }
  // A stand-in name for each `Identifier` placeholder shows whether the rest is a reference.
  const identifiers = parser
    .scanPlaceholders(text)
    .filter((placeholder) => placeholder.type.toLowerCase() === 'identifier');
  if (identifiers.length > 0) {
    const parameters = Object.fromEntries(identifiers.map(({ name }) => [name, '_identifier']));
    const standIn = relationKind(
      q.uncached.syntax.relation({ sql: text, parameters }).parseRelation(parser.context),
    );
    if (standIn !== undefined) {
      return standIn;
    }
  }
  throw new TableExpressionTextError(text);
}

function relationKind(relation: QueryNode): TableExpressionTextKind | undefined {
  return relation.kind === 'identifier'
    ? 'name'
    : relation.kind === 'table_function'
      ? 'call'
      : undefined;
}
