import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';

/** One selectable segment: the value written on select, and its label. */
export type ElementSwitchCase = {
  value: string;
  label: string;
};

type ElementSwitchInput = {
  /** Currently selected value (the bound slot's value); `''` when unmatched. */
  selected: string;
  /** Absent when the binding is read-only — the control disables. */
  setSelected?: StateSetter<string>;
  cases: ElementSwitchCase[];
};

export type ElementSwitch = {
  '@element/switch': ElementSwitchInput;
};
