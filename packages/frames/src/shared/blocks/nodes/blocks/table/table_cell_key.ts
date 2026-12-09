/**
 * The key a row of `@element/table` holds its cell for column `colIdx` under.
 *
 * Rows are keyed rather than positional because a cell block that reduces to a
 * multi-child `@element/fragment` inlines into an array slot and would lengthen
 * the row past its column count; a record slot keeps the fragment's children
 * under the one key. The prefix keeps the keys off the integer-like path, so
 * `Object.values` on a row yields column order.
 *
 * Lives apart from `table_schema.ts` so a consumer can import it without
 * pulling in the block schema graph.
 */
export function tableCellKey(colIdx: number): string {
  return `c${colIdx}`;
}
