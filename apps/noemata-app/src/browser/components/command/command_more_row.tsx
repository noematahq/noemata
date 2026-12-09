import { Text } from '@chakra-ui/react';
import { LuChevronDown } from 'react-icons/lu';
import { TypeaheadRow } from '../typeahead/typeahead_row.tsx';

interface CommandMoreRowProps {
  id: string;
  /** How many rows of the group are hidden behind this row. */
  hiddenCount: number;
  highlighted: boolean;
  onSelect: () => void;
}

/**
 * The trailing "N more…" option closing a collapsed command group. The same
 * comfortable (two-line) height as the result rows so the list keeps one
 * rhythm, with muted caption styling to read as an affordance rather than a
 * result; selecting it expands the group in place.
 */
export function CommandMoreRow({ id, hiddenCount, highlighted, onSelect }: CommandMoreRowProps) {
  return (
    <TypeaheadRow
      id={id}
      highlighted={highlighted}
      onSelect={onSelect}
      scrollIntoViewOnHighlight
      icon={<LuChevronDown />}
      label={
        <Text as="span" textStyle="caption">
          {hiddenCount} more…
        </Text>
      }
    />
  );
}
