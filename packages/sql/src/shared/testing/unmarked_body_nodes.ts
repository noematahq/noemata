import type { InternedMark } from '../interned_mark.ts';
import type { QueryInterningTable } from '../query_interning_table.ts';
import { QueryNodeBase } from '../query_node_base.ts';

/**
 * Checks the `markInterned` of the node classes against their bodies. For
 * each node of `table` that `mark` visited, it walks the body through
 * arrays, `Map`s, `Set`s and the own properties of every other object, and
 * returns `<kind of the holder> > <kind of the held node>` for each query
 * node it finds that the mark did not visit and that is no node of a table
 * above. The list is empty when every class passes each node of its body to
 * the mark.
 */
export function unmarkedBodyNodes(table: QueryInterningTable, mark: InternedMark): string[] {
  const unmarked = new Set<string>();
  for (const holder of table.nodes()) {
    if (!QueryNodeBase.markedIn(holder, mark)) {
      continue;
    }
    const seen = new Set<object>();
    const walk = (value: unknown): void => {
      if (typeof value !== 'object' || value === null || seen.has(value)) {
        return;
      }
      seen.add(value);
      if (value instanceof QueryNodeBase) {
        const level = QueryNodeBase.internedLevel(value);
        const above = level !== 0 && level < mark.level;
        if (!above && !QueryNodeBase.markedIn(value, mark)) {
          unmarked.add(`${holder.kind} > ${value.kind}`);
        }
        return;
      }
      if (value instanceof Map) {
        for (const [key, element] of value) {
          walk(key);
          walk(element);
        }
      } else if (value instanceof Set) {
        value.forEach(walk);
      }
      Object.values(value).forEach(walk);
    };
    walk(holder.body);
  }
  return [...unmarked].sort();
}
