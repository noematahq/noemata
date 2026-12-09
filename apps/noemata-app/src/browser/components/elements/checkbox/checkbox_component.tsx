import { Checkbox, Switch } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementCheckbox } from '@noemata/frames/shared/blocks/nodes/blocks/checkbox/checkbox_element.ts';
import { CheckboxControl } from '../../../ui/checkbox_control.tsx';

export const CheckboxComponent: ComponentElement<ElementCheckbox> = (props) => {
  const {
    checked,
    setChecked,
    title,
    display,
    variant,
    busy,
    ariaHasPopup,
    ariaExpanded,
    children,
  } = props;
  const disabled = !setChecked || busy;
  const ariaProps = { 'aria-haspopup': ariaHasPopup, 'aria-expanded': ariaExpanded };

  if (display === 'switch') {
    return (
      <>
        <Switch.Root
          variant={variant}
          checked={checked}
          disabled={disabled}
          onCheckedChange={(details) => setChecked?.(details.checked)}
        >
          <Switch.HiddenInput {...ariaProps} />
          <Switch.Control>
            <Switch.Thumb />
          </Switch.Control>
          {title !== undefined && <Switch.Label>{title}</Switch.Label>}
        </Switch.Root>
        {children}
      </>
    );
  }

  return (
    <>
      <Checkbox.Root
        variant={variant}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(details) => setChecked?.(Boolean(details.checked))}
      >
        <Checkbox.HiddenInput {...ariaProps} />
        <CheckboxControl />
        {title !== undefined && <Checkbox.Label>{title}</Checkbox.Label>}
      </Checkbox.Root>
      {children}
    </>
  );
};
