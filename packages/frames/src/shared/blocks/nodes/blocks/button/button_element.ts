import type { ElementPositionedIcon } from '@noemata/frames/shared/blocks/nodes/blocks/icon/icon_element.ts';
import type { ButtonVariant } from '@noemata/frames-schema/blocks/nodes/blocks/button/button_schema.ts';
import type {
  BackgroundColor,
  Size,
  TextColor,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';

interface ElementButtonInput {
  title: string;
  size: Size;
  variant: ButtonVariant;
  color: TextColor;
  /** Present when `background` is authored; the variant's fill applies otherwise. */
  background?: BackgroundColor;
  disabled: boolean;
  /** Whether a `click` action is running; the button shows a spinner and ignores clicks. */
  busy: boolean;
  /** Present when `icon` is authored. */
  icon?: ElementPositionedIcon;
  onClick: () => void;
  /** Present when `click` is a surface such as a drawer. */
  ariaHasPopup?: TriggerableAriaHasPopup;
  ariaExpanded: boolean;
  /**
   * The surface opened by this button, or the action running for its current
   * activation. The list is empty otherwise. Portaled surfaces such as drawers
   * render through their own component.
   */
  children: Node[];
}

export type ElementButton = {
  '@element/button': ElementButtonInput;
};
