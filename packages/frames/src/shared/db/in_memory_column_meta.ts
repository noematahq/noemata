import type { InMemoryExpression } from '@noemata/sql/plan/query_plan.ts';
import type { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import type { InMemoryPlannedColumn } from './in_memory_arrow_type.ts';

/**
 * Collects `columnMeta` for output columns that read input columns unchanged.
 */
export class CarriedColumnMeta {
  meta: Record<string, ColumnMeta> | undefined;

  /** Copies a column's metadata to `output` when the input column has metadata. */
  carry(table: Table, name: string, output: string): void {
    if (Object.hasOwn(table.columnMeta, name)) {
      (this.meta ??= {})[output] = table.columnMeta[name]!;
    }
  }

  /**
   * Copies input metadata to `output` when `column` is a bare column reference.
   * `names` contains the input table's column names.
   */
  carryComputed(
    table: Table,
    names: readonly string[],
    column: InMemoryPlannedColumn & { readonly expression?: InMemoryExpression<number> },
    output: string,
  ): void {
    const { expression } = column;
    if (expression !== undefined && 'column' in expression) {
      this.carry(table, names[expression.column.ref]!, output);
    }
  }
}
