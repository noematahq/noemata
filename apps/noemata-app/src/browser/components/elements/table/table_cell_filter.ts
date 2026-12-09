import type { CellFilterTarget } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';

/** The active cell menu: which cell's target, anchored at the trigger's rect. */
export interface CellFilterMenuState {
  target: CellFilterTarget;
  rect: DOMRect;
  row: number;
  column: number;
}
