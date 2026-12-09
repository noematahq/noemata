import type { CheckboxDisplay } from '@noemata/frames-schema/blocks/nodes/blocks/checkbox/checkbox_schema.ts';
import type { ControlVariant } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';

type ElementCheckboxInput = {
  title?: string;
  checked: boolean;
  display: CheckboxDisplay;
  variant: ControlVariant;
  /** Absent when `checked` is read-only and `change` is omitted; the control is then disabled. */
  setChecked?: StateSetter<boolean>;
  /** Whether a `change` action is running; the control is disabled while it runs. */
  busy: boolean;
  /** `aria-haspopup` value advertised when `change` is set. */
  ariaHasPopup?: TriggerableAriaHasPopup;
  /** Whether the `change` triggerable is active. */
  ariaExpanded: boolean;
  /**
   * The active `change` triggerable, scoped to the toggled value. The list is
   * empty when the triggerable is closed. Portaled surfaces such as drawers
   * render through their own component.
   */
  children: Node[];
};

export type ElementCheckbox = {
  '@element/checkbox': ElementCheckboxInput;
};
