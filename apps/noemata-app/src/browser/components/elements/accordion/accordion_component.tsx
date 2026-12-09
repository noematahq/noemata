import { Accordion, HStack } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementAccordion } from '@noemata/frames/shared/blocks/nodes/blocks/accordion/accordion_element.ts';

export const AccordionComponent: ComponentElement<ElementAccordion> = (props) => {
  return (
    <Accordion.Root
      multiple={props.multiple}
      value={props.value}
      onValueChange={(details) => props.setValue(details.value)}
    >
      {props.items.map((item) => {
        const slots = props.children[item.key];
        return (
          <Accordion.Item key={item.key} value={item.key} gap="none">
            {/* The aside sits beside the trigger, since a button can't hold
                interactive content. The `accordion` recipe styles the trigger
                (interactive header, tightened gap). */}
            <HStack gap="sm">
              <Accordion.ItemTrigger flex="1" minW="0">
                <Accordion.ItemIndicator />
                {slots?.title}
              </Accordion.ItemTrigger>
              {slots?.aside}
            </HStack>
            <Accordion.ItemContent>
              <Accordion.ItemBody>{slots?.body ?? null}</Accordion.ItemBody>
            </Accordion.ItemContent>
          </Accordion.Item>
        );
      })}
    </Accordion.Root>
  );
};
