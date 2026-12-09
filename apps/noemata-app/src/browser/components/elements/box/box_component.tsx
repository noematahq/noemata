import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementBox } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import { BoxView } from '../util/box_view.tsx';

export const BoxComponent: ComponentElement<ElementBox> = ({ role, children, ...box }) => (
  <BoxView box={box} role={role}>
    {children}
  </BoxView>
);
