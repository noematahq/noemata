import type { Table } from '@noemata/table/table.ts';
import type { ElementMark } from './marks/mark.ts';

/** A lowered `@element/plot` mark paired with its resolved data {@link Table}. */
export interface MarkWithDataTable {
  mark: ElementMark;
  table: Table;
}
