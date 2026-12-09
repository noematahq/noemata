import { Box } from '@chakra-ui/react';
import { useEffect, useRef } from 'react';
import {
  TYPEAHEAD_ROW_HEIGHT,
  TYPEAHEAD_ROW_LINE_HEIGHT,
} from '../../typeahead/typeahead_row_metrics.ts';

interface TimerangePresetRowProps {
  /** Stable option id for `aria-activedescendant` wiring from the trigger. */
  id?: string;
  label: string;
  /**
   * The row Enter would pick — the active preset when idle, or the first match
   * while filtering. Rendered with the brand accent (tint + left bar).
   */
  selected: boolean;
  onSelect: () => void;
}

/**
 * A quick-range row. Unlike the shared {@link TypeaheadRow} (neutral gray
 * highlight, used by the command palette and search), the selected row here
 * carries the brand accent to read as the *current* selection — matching the
 * calendar's brand-tinted range. The accent comes from the shared
 * `optionRowAccent` layer style, which keys off `data-checked`
 * (`aria-selected` stays for the combobox aria wiring). `onMouseDown` is
 * prevented so clicking never blurs the trigger input first (which would
 * dismiss the popover).
 */
export function TimerangePresetRow({ id, label, selected, onSelect }: TimerangePresetRowProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selected) {
      ref.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [selected]);

  return (
    <Box
      ref={ref}
      id={id}
      role="option"
      aria-selected={selected}
      data-checked={selected || undefined}
      onClick={onSelect}
      onMouseDown={(event) => event.preventDefault()}
      colorPalette="brand"
      layerStyle="optionRowAccent"
      display="flex"
      alignItems="center"
      lineHeight={TYPEAHEAD_ROW_LINE_HEIGHT}
      scrollSnapAlign="start"
      css={{ height: TYPEAHEAD_ROW_HEIGHT.compact }}
      padding="md"
    >
      <Box as="span" overflow="hidden" whiteSpace="nowrap" textOverflow="ellipsis">
        {label}
      </Box>
    </Box>
  );
}
