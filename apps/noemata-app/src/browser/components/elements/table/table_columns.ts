import type { ElementTableColumns } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';

/** The displayed keys with the column at `from` moved to `to`. */
export function moveDisplayed(columns: ElementTableColumns, from: number, to: number): string[] {
  const next = columns.displayed.map((column) => column.id);
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Whether the column at `index` may be hidden: the last displayed column stays. */
export function canHideDisplayed(columns: ElementTableColumns): boolean {
  return columns.displayed.length > 1;
}

/** The displayed keys without the column at `index`. */
export function hideDisplayed(columns: ElementTableColumns, index: number): string[] {
  return columns.displayed.filter((_, position) => position !== index).map((column) => column.id);
}

/**
 * The displayed keys with `id` toggled: a displayed column leaves the list, a
 * hidden one is inserted at its authored position among the displayed ones.
 */
export function toggleDisplayed(columns: ElementTableColumns, id: string): string[] {
  const rank = new Map(columns.available.map((column, position) => [column.id, position]));
  const next = columns.displayed.map((column) => column.id);
  const at = next.indexOf(id);
  if (at !== -1) {
    next.splice(at, 1);
    return next;
  }
  const position = rank.get(id) ?? Number.POSITIVE_INFINITY;
  const insertAt = next.findIndex((key) => (rank.get(key) ?? -1) > position);
  next.splice(insertAt === -1 ? next.length : insertAt, 0, id);
  return next;
}
