import type { ReactNode } from 'react';

export interface Choice {
  value: string;
  /** Text of the menu item. */
  label: string;
  /** Muted text after the label in the menu. */
  hint?: string;
  /** Text of the button while this choice is selected. Defaults to `label`. */
  selectedLabel?: string;
}

/** A selector of the composer toolbar. */
export interface ChoiceControl {
  key: string;
  /** Accessible name of the control, and its group label in the overflow menu. */
  label: string;
  icon: ReactNode;
  choices: readonly Choice[];
  value: string;
  onChange(value: string): void;
  disabled: boolean;
}

/** Returns the text the control's button shows for its selected choice. */
export function selectedLabel(control: ChoiceControl): string {
  const selected = control.choices.find((choice) => choice.value === control.value);
  // A stored session can name a model that is no longer offered.
  return selected?.selectedLabel ?? selected?.label ?? control.value;
}
