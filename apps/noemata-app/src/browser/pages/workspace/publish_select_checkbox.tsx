import { Checkbox } from '@chakra-ui/react';
import { CheckboxControl } from '../../ui/checkbox_control.tsx';
import { checkedStateOf } from './checked_state.ts';

/**
 * Ticks `paths` for a bulk action. It shows a partial tick when only some of
 * `paths` are selected.
 */
export function PublishSelectCheckbox({
  label,
  paths,
  selected,
  disabled,
  onSelect,
}: {
  /** What the checkbox selects, read as "Select <label>". */
  label: string;
  paths: readonly string[];
  selected: ReadonlySet<string>;
  disabled: boolean;
  onSelect: (paths: readonly string[], checked: boolean) => void;
}) {
  return (
    <Checkbox.Root
      size="sm"
      checked={checkedStateOf(paths, selected)}
      disabled={disabled}
      aria-label={`Select ${label}`}
      onCheckedChange={(details) => onSelect(paths, details.checked === true)}
    >
      <Checkbox.HiddenInput />
      <CheckboxControl />
    </Checkbox.Root>
  );
}
