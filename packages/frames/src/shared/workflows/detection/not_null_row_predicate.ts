import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { Table } from '@noemata/table/table.ts';

/**
 * The row predicate `column IS NOT NULL`, as a query node and as a test
 * over a table.
 */
export class NotNullRowPredicate implements InternedHolder {
  readonly column: string;
  readonly node: QueryExpressionNode;

  constructor(build: QueryBuilder, column: string) {
    this.column = column;
    this.node = build.isNull(build.ident(column), { negated: true });
  }

  /**
   * Whether a row of `table` may satisfy the predicate. Returns `false` only
   * when the Arrow validity of `column` marks every row null, which reads the
   * column's null count without decoding its values.
   */
  mayHoldIn(table: Table): boolean {
    const values = table.getChild(this.column).toArrow();
    return values.nullCount < values.length;
  }

  markInterned(mark: InternedMark): void {
    mark.node(this.node);
  }
}
