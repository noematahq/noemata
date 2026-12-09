/**
 * The key `@element/kv`'s `children.values` holds the node for column `index`
 * under, counting columns across every section in order.
 *
 * Values are keyed rather than positional because a block column that reduces
 * to a multi-child `@element/fragment` inlines into an array slot and would
 * shift every later section's columns; a record slot keeps the fragment's
 * children under the one key. The prefix keeps the keys off the integer-like
 * path, so `Object.values` yields column order.
 *
 * Lives apart from `kv_schema.ts` so a consumer can import it without pulling
 * in the block schema graph.
 */
export function kvValueKey(index: number): string {
  return `v${index}`;
}
