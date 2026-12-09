import { Box, chakra } from '@chakra-ui/react';
import { useEffect, useRef } from 'react';
import { TypeaheadRowContent, type TypeaheadRowContentProps } from './typeahead_row_content.tsx';
import { TYPEAHEAD_ROW_HEIGHT, TYPEAHEAD_ROW_LINE_HEIGHT } from './typeahead_row_metrics.ts';

export interface TypeaheadRowProps extends TypeaheadRowContentProps {
  id?: string;
  /** Whether this row is the active/keyboard-highlighted option. */
  highlighted?: boolean;
  onSelect?: () => void;
  /**
   * Render the clickable leaf as a real `<a>` so links keep native affordances
   * (middle-click, open-in-new-tab). `onSelect` still fires for left-clicks so
   * the host can close the popover. Used by the command modal's link commands.
   */
  href?: string;
  /**
   * Scroll the row into view when it becomes highlighted. Enable inside a
   * scrolling listbox driven by keyboard navigation (search, timerange) so the
   * active row follows the arrow keys; leave off for non-scrolling lists.
   */
  scrollIntoViewOnHighlight?: boolean;
  /**
   * The row is one option of an enclosing listbox — the default, and what every
   * {@link TypeaheadList} consumer wants. Set `false` for a row that stands on
   * its own as plain navigation (the frames home list): it drops the `option`
   * ARIA role, which misreports the row when no listbox owns it, along with the
   * blur guard, which only matters when a click must not dismiss a popover.
   */
  inListbox?: boolean;
}

/**
 * An interactive typeahead option: the shared selected/hover treatment, fixed
 * per-density height, and click handling around a {@link TypeaheadRowContent}.
 * Used by every hand-rolled listbox (command modal, search dropdown, timerange
 * presets) where the host owns keyboard navigation and passes `highlighted`.
 *
 * The bound Option element does NOT use this — it lets Chakra `Combobox.Item`
 * own selection/hover and only borrows `TypeaheadRowContent` for the layout.
 *
 * `onMouseDown` is prevented so clicking a row never blurs the input first
 * (which would dismiss the popover before the click resolves).
 */
export function TypeaheadRow({
  id,
  highlighted = false,
  onSelect,
  href,
  scrollIntoViewOnHighlight = false,
  inListbox = true,
  compact = false,
  ...content
}: TypeaheadRowProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (highlighted && scrollIntoViewOnHighlight) {
      ref.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [highlighted, scrollIntoViewOnHighlight]);

  const leaf = (
    <Box
      display="flex"
      alignItems="center"
      paddingX="sm"
      lineHeight={TYPEAHEAD_ROW_LINE_HEIGHT}
      css={{ height: compact ? TYPEAHEAD_ROW_HEIGHT.compact : TYPEAHEAD_ROW_HEIGHT.comfortable }}
    >
      <TypeaheadRowContent compact={compact} {...content} />
    </Box>
  );

  return (
    <Box
      ref={ref}
      id={id}
      role={inListbox ? 'option' : undefined}
      aria-selected={inListbox ? highlighted : undefined}
      onClick={onSelect}
      onMouseDown={inListbox ? (event) => event.preventDefault() : undefined}
      layerStyle="interactive"
      scrollSnapAlign="start"
      bg={highlighted ? 'bg.emphasized' : undefined}
    >
      {href != null ? (
        <chakra.a
          href={href}
          display="block"
          textDecoration="none"
          color="inherit"
          _hover={{ textDecoration: 'none' }}
        >
          {leaf}
        </chakra.a>
      ) : (
        leaf
      )}
    </Box>
  );
}
