import type {
  QueryExpressionNode,
  QueryLogicalType,
  QueryNode,
  QueryRenderOptions,
  RenderedQuery,
} from './query_node.ts';
import type {
  ComposedStatement,
  StatementASTOptions,
  StatementText,
} from './composed_statement.ts';
import type { SQLDialect } from './sql_dialect.ts';

/** Writes query nodes as a dialect's SQL text. */
export interface QueryRenderer {
  /** The dialect's name, under which a node keeps its renderings. */
  readonly name: SQLDialect;

  /**
   * Render a node tree to SQL text and the values it binds. Parameter nodes
   * are allocated collision-free under the `qp` prefix; a fragment's own
   * `{name:Type}` placeholders keep their names unless another value is
   * already bound under one, in which case that fragment's occurrences are
   * renamed. With `options.levels`, the result lists the nested levels that
   * carry their own context.
   *
   * A caller renders text that is parsed again, as a fragment of another
   * statement, or shown: a free placeholder keeps the name under which a
   * context gives its value. A statement that is executed is composed with
   * {@link ast}.
   */
  render(node: QueryNode, options?: QueryRenderOptions): RenderedQuery;

  /**
   * The statement AST of `node` for an execution: one fragment in
   * `options.region` that references the kept fragments of the closed
   * interned nodes and of the text leaves below `node`. Each placeholder that
   * the tree leaves free takes a hole, a position of the statement's
   * parameter list, which a binding at the root gives it; its value is that
   * of `options.parameters` for its name, or the caller's to supply
   * (`ComposedStatement.holes`). A database request prints each hole as the
   * placeholder of its position. The statement is never parsed again, so no
   * free placeholder keeps its name; text that is parsed again or shown is
   * rendered with {@link render}. The caller disposes the result when it has
   * read the statement.
   */
  ast(node: QueryNode, options: StatementASTOptions): ComposedStatement;

  /**
   * The SQL text of `composed` on one line, and the position of the value of
   * each name it binds a value by. A literal slot value prints as the
   * placeholder of its position, so the text does not depend on the values
   * of the statement's parameter list. The caller keeps `composed` open
   * during the call.
   */
  print(composed: ComposedStatement): StatementText;

  /**
   * SQL laid out for a reader: one clause per line, subqueries indented. Text
   * the dialect cannot parse comes back unchanged rather than throwing.
   */
  format(sql: string): string;

  /** The dialect's type name for a logical type: `int64` → `Int64` (ClickHouse), `BIGINT` (DuckDB). */
  typeName(type: QueryLogicalType): string;

  /** A bound-parameter placeholder: `{name:Type}` for ClickHouse, `$name` for DuckDB. `type` is already the dialect's name. */
  formatPlaceholder(name: string, type: string): string;

  /**
   * The literal that binds `value` to a placeholder of the dialect's `type`,
   * or `undefined` when the dialect writes no literal of the type for the
   * value.
   */
  placeholderLiteral(type: string, value: unknown): QueryExpressionNode | undefined;
}
