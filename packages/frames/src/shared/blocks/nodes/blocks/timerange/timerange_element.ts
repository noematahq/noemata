import type { TimeInterval, Timerange } from '@noemata/std/timerange/timerange_types.ts';
import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import type {
  Height,
  Spacing,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/** The comparison dropdown beside the picker. */
export interface ElementTimerangeComparison {
  /** The offsets available for the current window, shortest first. */
  options: TimeInterval[];
  /** Sets the comparison offset, or turns the comparison off with `undefined`. */
  setComparison: (comparison: TimeInterval | undefined) => void;
}

type ElementTimerangeInput = {
  timerange: Timerange;
  /** Absent when the binding is read-only — the picker can't be opened. */
  setTimerange?: StateSetter<Timerange>;
  /** Absent when the block doesn't set `comparison` or the binding is read-only. */
  comparison?: ElementTimerangeComparison;
  width?: Width;
  height?: Height;
  /** Resolved inner padding around the trigger. */
  padding?: Spacing;
};

export type ElementTimerange = {
  '@element/timerange': ElementTimerangeInput;
};
