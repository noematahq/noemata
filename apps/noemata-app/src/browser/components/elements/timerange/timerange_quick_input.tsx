import { Box, Input } from '@chakra-ui/react';
import { LuChevronDown, LuClock } from 'react-icons/lu';
import { forwardRef, useCallback } from 'react';
import { InputAdornment } from '../../typeahead/input_adornment.tsx';

/**
 * The gap between the value and the chevron. `xl` (1.5rem) leaves the two a
 * little close, so this is that plus 2px.
 */
const VALUE_CHEVRON_GAP = 'calc(1.5rem + 2px)';

/**
 * Room the field needs beside the value: the input's `pl="2xl"` (2rem, the
 * clock) plus {@link VALUE_CHEVRON_GAP}, plus its 1px border on each side. The
 * border counts because the input is `border-box`, so padding and border come
 * out of the declared width rather than adding to it — without it the value
 * clips by the width of the borders.
 *
 * Written as a length rather than the spacing vars because it is measured
 * inside a `calc()` against `ch`, where an undefined var would silently void
 * the whole expression.
 */
const ADORNMENT_SPACE = `calc(2rem + ${VALUE_CHEVRON_GAP} + 4px)`;

interface TimerangeQuickInputProps {
  displayValue: string;
  isOpen: boolean;
  filterText: string;
  onFilterTextChange: (text: string) => void;
  /** Open the popover — on click or when focus first lands here (e.g. via Tab). */
  onRequestOpen: () => void;
  /** Move the quick-range highlight by `delta` rows (ArrowDown = +1, ArrowUp = -1). */
  onMove: (delta: number) => void;
  /** Called when the user presses Enter while the input is focused. */
  onEnter: () => void;
  /**
   * Called on Tab (without Shift) while the popover is open. Returns whether it
   * moved focus into the popover, in which case the browser's Tab is cancelled.
   */
  onTabIntoPopover: () => boolean;
  /** id of the quick-range listbox, for the combobox `aria-controls` link. */
  listboxId?: string;
  /** id of the highlighted option, mirrored to `aria-activedescendant`. */
  activeDescendantId?: string;
}

export const TimerangeQuickInput = forwardRef<HTMLInputElement, TimerangeQuickInputProps>(
  function TimerangeQuickInput(
    {
      displayValue,
      isOpen,
      filterText,
      onFilterTextChange,
      onRequestOpen,
      onMove,
      onEnter,
      onTabIntoPopover,
      listboxId,
      activeDescendantId,
    },
    ref,
  ) {
    const handleChange = useCallback(
      (e: React.ChangeEvent<HTMLInputElement>) => {
        onFilterTextChange(e.target.value);
      },
      [onFilterTextChange],
    );

    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent) => {
        switch (e.key) {
          case 'ArrowDown':
            e.preventDefault();
            onMove(1);
            return;
          case 'ArrowUp':
            e.preventDefault();
            onMove(-1);
            return;
          case 'Enter':
            e.preventDefault();
            onEnter();
            return;
          case 'Tab':
            // The popover renders in a portal, so the browser's Tab would move
            // focus past it and close it.
            if (!e.shiftKey && isOpen && onTabIntoPopover()) {
              e.preventDefault();
            }
            return;
        }
      },
      [onMove, onEnter, onTabIntoPopover, isOpen],
    );

    return (
      // Sized to the value it shows, floored at `minW` and capped by the space
      // the row has. The width comes from a `ch` measure of the value: an
      // `<input>` takes its intrinsic width from its `size` attribute rather
      // than its value, so a percentage-width field would sit at its floor and
      // clip a long range even with room to spare. `ch` is exact here because
      // the UI font is monospace. See {@link ADORNMENT_SPACE} for the rest.
      // The box is a flex container so it is as tall as the input. A block box
      // around the inline-block input adds line-box space below it, and the
      // adornments then center too low.
      <Box
        position="relative"
        display="flex"
        minW="52"
        width={isOpen ? undefined : `calc(${displayValue.length}ch + ${ADORNMENT_SPACE})`}
        maxWidth="100%"
      >
        <Input
          ref={ref}
          size="sm"
          w="full"
          pl="2xl"
          pr={isOpen ? undefined : VALUE_CHEVRON_GAP}
          value={isOpen ? filterText : displayValue}
          placeholder="Select time range..."
          onChange={handleChange}
          onClick={onRequestOpen}
          onFocus={onRequestOpen}
          onKeyDown={handleKeyDown}
          readOnly={!isOpen}
          cursor={isOpen ? 'text' : 'pointer'}
          textOverflow={!isOpen ? 'ellipsis' : undefined}
          aria-label="Time range"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-autocomplete="list"
          aria-controls={isOpen ? listboxId : undefined}
          aria-activedescendant={activeDescendantId}
        />
        <InputAdornment side="start">
          <LuClock size={14} />
        </InputAdornment>
        {/* Closed: a dropdown affordance. Hidden while open so the field reads
            purely as a filter input. */}
        {!isOpen && (
          <InputAdornment side="end">
            <LuChevronDown size={14} />
          </InputAdornment>
        )}
      </Box>
    );
  },
);
