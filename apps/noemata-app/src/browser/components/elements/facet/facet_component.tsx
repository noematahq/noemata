import { Checkbox, Icon, Input, Stack, Text } from '@chakra-ui/react';
import { LuSearch } from 'react-icons/lu';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementFacet } from '@noemata/frames/shared/blocks/nodes/blocks/facet/facet_element.ts';
import { TypeaheadInput } from '../../typeahead/typeahead_input.tsx';
import { TypeaheadLoadingIndicator } from '../../typeahead/typeahead_loading_indicator.tsx';
import { TypeaheadEmptyState, TypeaheadErrorBanner } from '../../typeahead/typeahead_status.tsx';
import { CheckboxControl } from '../../../ui/checkbox_control.tsx';

/**
 * `@element/facet` — an always-visible multi-select value list under an optional
 * header. When `setInput` is present, a search input renders above the rows and
 * filters the values (selected values stay visible regardless). Options arrive
 * already resolved and capped from `@block/facet`, so loading/empty/error
 * surface inline.
 */
export const FacetComponent: ComponentElement<ElementFacet> = (props) => {
  const { title, selected, setSelected, options, loading, error, input, setInput, placeholder } =
    props;

  const disabled = !setSelected;
  const empty = options.length === 0;

  const toggle = (value: string, checked: boolean) => {
    setSelected?.(checked ? [...selected, value] : selected.filter((entry) => entry !== value));
  };

  return (
    <Stack gap="sm" textAlign="start">
      {title ? (
        <Text fontSize="sm" truncate>
          {title}
        </Text>
      ) : null}

      {setInput ? (
        <TypeaheadInput
          startElement={
            <Icon size="sm" color="fg.muted">
              <LuSearch />
            </Icon>
          }
          endElement={<TypeaheadLoadingIndicator visible={loading} />}
        >
          <Input
            placeholder={placeholder}
            value={input ?? ''}
            onChange={(event) => setInput(event.target.value)}
            variant="flushed"
            border="none"
            flex={1}
            height="full"
            paddingX="none"
          />
        </TypeaheadInput>
      ) : null}

      {empty ? (
        <TypeaheadEmptyState isLoading={loading} emptyLabel="No values" />
      ) : (
        <Stack gap="none" alignItems="stretch">
          {options.map((option) => (
            <Checkbox.Root
              key={option.title}
              checked={selected.includes(option.title)}
              disabled={disabled}
              onCheckedChange={(details) => toggle(option.title, Boolean(details.checked))}
              width="full"
              padding="sm"
              borderRadius="none"
              layerStyle={disabled ? undefined : 'interactive'}
            >
              <Checkbox.HiddenInput />
              <CheckboxControl />
              <Checkbox.Label truncate>{option.title}</Checkbox.Label>
            </Checkbox.Root>
          ))}
        </Stack>
      )}

      {error ? <TypeaheadErrorBanner error={error} /> : null}
    </Stack>
  );
};
