import { SegmentGroup } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementSwitch } from '@noemata/frames/shared/blocks/nodes/blocks/switch/switch_element.ts';

export const SwitchComponent: ComponentElement<ElementSwitch> = (props) => {
  const { selected, setSelected, cases } = props;

  return (
    <SegmentGroup.Root
      value={selected || null}
      disabled={!setSelected}
      onValueChange={(e) => {
        if (e.value != null) {
          setSelected?.(e.value);
        }
      }}
    >
      <SegmentGroup.Indicator />
      <SegmentGroup.Items items={cases} />
    </SegmentGroup.Root>
  );
};
