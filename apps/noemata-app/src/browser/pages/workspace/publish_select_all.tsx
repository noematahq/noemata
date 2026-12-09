import { Checkbox, HStack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { CheckboxControl } from '../../ui/checkbox_control.tsx';
import { edgeRule } from '../../ui/rule.ts';
import { checkedStateOf } from './checked_state.ts';

/**
 * Renders a checkbox for selecting every path in a list, with bulk actions
 * beside it. The actions remain in place when no paths are selected.
 */
export function PublishSelectAll({
  paths,
  selected,
  disabled,
  onSelect,
  children,
}: {
  paths: readonly string[];
  selected: ReadonlySet<string>;
  disabled: boolean;
  onSelect: (paths: readonly string[], checked: boolean) => void;
  /** The actions for the ticked paths. */
  children: ReactNode;
}) {
  const count = paths.filter((path) => selected.has(path)).length;
  return (
    <HStack gap="md" paddingX="md" minH="8" {...edgeRule(['top', 'start', 'end'], 'border')}>
      <Checkbox.Root
        size="sm"
        checked={checkedStateOf(paths, selected)}
        disabled={disabled}
        onCheckedChange={(details) => onSelect(paths, details.checked === true)}
      >
        <Checkbox.HiddenInput />
        <CheckboxControl />
        <Checkbox.Label>
          <Text color="fg.muted">
            {count === 0 ? 'Select all' : `${count} of ${paths.length} selected`}
          </Text>
        </Checkbox.Label>
      </Checkbox.Root>
      <HStack gap="sm" marginStart="auto">
        {children}
      </HStack>
    </HStack>
  );
}
