import type { Table } from '@noemata/table/table.ts';
import type { ColumnMeta } from '@noemata/table/value_meta.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';

/**
 * Copies view-scalar titles and formats to result columns. Uses the result
 * column's name or its source name in `sources` to find the declaration.
 */
// TODO(column-units): Infer units for columns produced by SQL re-aggregation.
export function applyColumnPresentation(
  table: Table,
  frameRuntime: FrameRuntime,
  sources: ReadonlyMap<string, string>,
): Table {
  const view = frameRuntime.frame.view.lowered;
  let overlay: Record<string, ColumnMeta> | undefined;
  for (const name of table.names) {
    const binding = view.declaredScalar(sources.get(name) ?? name);
    if (binding !== undefined) {
      (overlay ??= {})[name] = { label: binding.title, format: binding.format };
    }
  }
  return overlay === undefined ? table : table.withColumnMeta(overlay);
}
