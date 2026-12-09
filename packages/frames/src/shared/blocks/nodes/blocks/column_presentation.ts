import type { Format } from '@noemata/format/format.ts';
import type { Table } from '@noemata/table/table.ts';
import type { FrameRuntime } from '../../../db/frame_runtime.ts';

/** What a column is called and how its values read. */
export interface ColumnPresentation {
  label?: string;
  format?: Format;
}

/**
 * Resolve the declared presentation of the names a block displays.
 *
 * A name the result carries a stamp for answers from its `columnMeta`, which
 * the query boundary wrote from the view scalar the column projects. Every
 * other name is looked up in the view, which covers the two cases a table
 * cannot answer for: a `column` naming a view column the query never projected
 * (a cell that filters on the aggregate behind it), and a deferred column whose
 * entry has yet to land — so a header keeps its text and width across the load
 * instead of appearing bare and then jumping.
 *
 * Names with nothing declared anywhere are absent from the result.
 *
 * `table` is `undefined` while a block's `from` has not resolved yet, which is
 * the state a `@block/kv` renders its labels in before its record arrives;
 * every name then answers from the view.
 */
export function resolveColumnPresentation(
  names: Iterable<string>,
  table: Table | undefined,
  frameRuntime: FrameRuntime,
): Map<string, ColumnPresentation> {
  const resolved = new Map<string, ColumnPresentation>();
  const unstamped = new Set<string>();
  for (const name of names) {
    const { label, format } = table?.columnMeta[name] ?? {};
    if (label !== undefined || format !== undefined) {
      resolved.set(name, { label, format });
    } else {
      unstamped.add(name);
    }
  }
  if (unstamped.size === 0) {
    return resolved;
  }
  const view = frameRuntime.frame.view.lowered;
  for (const name of unstamped) {
    const binding = view.declaredScalar(name);
    if (binding !== undefined) {
      resolved.set(name, { label: binding.title, format: binding.format });
    }
  }
  return resolved;
}
