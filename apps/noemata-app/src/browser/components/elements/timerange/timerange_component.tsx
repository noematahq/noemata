import { Flex, Popover, Portal } from '@chakra-ui/react';
import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import {
  isRelativeTimerange,
  resolveRelativeTimerange,
} from '@noemata/std/timerange/timerange_utils.ts';
import type { ElementTimerange } from '@noemata/frames/shared/blocks/nodes/blocks/timerange/timerange_element.ts';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import { DEFAULT_DATE_PATTERN } from '@noemata/format/format.ts';
import { ATTACHED_CONTROLS_CSS } from '../../../ui/attached_controls_css.ts';
import { dimensionStyles } from '../util/dimension.ts';
import { formatTimerange } from './timerange_format.ts';
import { TimerangePickerPanel } from './timerange_picker_panel.tsx';
import { TimerangeQuickInput } from './timerange_quick_input.tsx';
import { TimerangeRefreshButton } from './timerange_refresh_button.tsx';
import { TimerangeComparisonMenu } from './timerange_comparison_menu.tsx';
import {
  findActiveQuickRangeIndex,
  getVisibleQuickRangeOptions,
} from './timerange_quick_range_match.ts';
import { defaultQuickRanges, quickRangeGroups } from './timerange_quick_ranges.ts';

/**
 * Right-aligned under the trigger group. The -1px gutter overlaps the
 * popover's top outline with the trigger's bottom border, so the two read as
 * one control. The gutter is a raw pixel offset, not a spacing token.
 */
/** Elements that take focus from Tab. */
const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

const POPOVER_POSITIONING = { placement: 'bottom-end', gutter: -1 } as const;

export const TimerangeComponent: ComponentElement<ElementTimerange> = (props) => {
  const { setTimerange, timerange, comparison, width, height, padding } = props;

  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  // The keyboard-navigated highlight, or null to fall back to `defaultActiveIndex`.
  const [navIndex, setNavIndex] = useState<number | null>(null);

  const triggerRef = useRef<HTMLInputElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // Set on close; suppresses the focus-to-open that fires as focus returns to
  // the trigger, so closing (Escape/Cancel/outside) doesn't immediately reopen.
  const closedAtRef = useRef(0);
  const listboxId = useId();

  const dateFormat = DEFAULT_DATE_PATTERN;

  // The flat, ordered options the arrow keys move through and Enter selects —
  // the same order the quick-range list renders.
  const options = useMemo(
    () => getVisibleQuickRangeOptions(quickRangeGroups, filterText, timerange, dateFormat),
    [filterText, timerange, dateFormat],
  );

  // Where the highlight sits when the user hasn't arrow-navigated: the first
  // result while filtering, or the preset matching the current range when idle.
  const defaultActiveIndex = useMemo(() => {
    if (filterText.trim()) {
      return options.length > 0 ? 0 : -1;
    }
    return findActiveQuickRangeIndex(defaultQuickRanges, timerange);
  }, [filterText, options.length, timerange]);

  const activeIndex = navIndex ?? defaultActiveIndex;
  const activeDescendantId =
    open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined;

  const handleOpenChange = useCallback((details: { open: boolean }) => {
    setOpen(details.open);
    if (details.open) {
      setFilterText('');
      setNavIndex(null);
      requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    } else {
      closedAtRef.current = Date.now();
    }
  }, []);

  const requestOpen = useCallback(() => {
    // No setter → read-only binding; keep the popover closed.
    if (!setTimerange || Date.now() - closedAtRef.current < 250) {
      return;
    }
    setOpen(true);
  }, [setTimerange]);

  const handleFilterTextChange = useCallback((text: string) => {
    setFilterText(text);
    // Typing re-filters the list; drop the arrow-nav highlight back to the first.
    setNavIndex(null);
  }, []);

  const handleApply = useCallback(
    (selected: Timerange) => {
      setTimerange?.(selected);
      setOpen(false);
    },
    [setTimerange],
  );

  const handleMove = useCallback(
    (delta: number) => {
      const count = options.length;
      if (count === 0) {
        return;
      }
      const from = activeIndex < 0 ? (delta > 0 ? -1 : 0) : activeIndex;
      setNavIndex(Math.max(0, Math.min(count - 1, from + delta)));
    },
    [options.length, activeIndex],
  );

  const handleTriggerEnter = useCallback(() => {
    const option = options[activeIndex];
    if (option) {
      handleApply(option.timerange);
    }
  }, [options, activeIndex, handleApply]);

  /** Focuses the first focusable element in the popover; returns whether one exists. */
  const handleTabIntoPopover = useCallback(() => {
    const target = contentRef.current?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    if (!target) {
      return false;
    }
    target.focus();
    return true;
  }, []);

  const handleRefresh = useCallback(() => {
    if (!setTimerange) {
      return;
    }
    // Re-materialize a now-tracking range against a fresh "now" (sliding the
    // window forward); an absolute range is re-emitted as-is to re-run the
    // query. Preserve the quick-range label so the trigger keeps its name.
    if (isRelativeTimerange(timerange)) {
      const refreshed = resolveRelativeTimerange(timerange.from, timerange.to);
      setTimerange(timerange.label ? { ...refreshed, label: timerange.label } : refreshed);
    } else {
      setTimerange({ ...timerange });
    }
  }, [setTimerange, timerange]);

  const displayValue = formatTimerange(timerange, dateFormat);

  return (
    <Popover.Root
      open={open}
      onOpenChange={handleOpenChange}
      positioning={POPOVER_POSITIONING}
      autoFocus={false}
      lazyMount
      unmountOnExit
    >
      {/* The anchor spans the trigger + refresh so the right-aligned popover
          lines up with the whole control's right edge, and the two read as one
          attached control. */}
      {/* `maxWidth`/`minWidth` let the control give way when the row runs out
          of space: the trigger sizes itself to the range it shows, so without
          them a long range would push the row wider than its container. */}
      {/* `alignSelf: center` keeps the control at its own height in a taller
          row, instead of stretching to the row's height. The comparison menu
          sits before the anchor, separated by a gap, so it reads as its own
          control. */}
      <Flex
        display="inline-flex"
        alignSelf="center"
        alignItems="stretch"
        gap="sm"
        maxWidth="100%"
        minWidth={0}
        {...dimensionStyles(width, height)}
        padding={padding}
      >
        {comparison && (
          <TimerangeComparisonMenu {...comparison} value={timerange.comparison} open={open} />
        )}
        <Popover.Anchor
          display="inline-flex"
          alignItems="stretch"
          flex="1"
          minWidth={0}
          css={ATTACHED_CONTROLS_CSS}
        >
          <TimerangeQuickInput
            ref={triggerRef}
            displayValue={displayValue}
            isOpen={open}
            filterText={filterText}
            onFilterTextChange={handleFilterTextChange}
            onRequestOpen={requestOpen}
            onMove={handleMove}
            onEnter={handleTriggerEnter}
            onTabIntoPopover={handleTabIntoPopover}
            listboxId={listboxId}
            activeDescendantId={activeDescendantId}
          />
          {setTimerange && (
            <TimerangeRefreshButton timerange={timerange} onRefresh={handleRefresh} open={open} />
          )}
        </Popover.Anchor>
      </Flex>
      <Portal>
        <Popover.Positioner>
          {/* The outline takes the open trigger's border color. */}
          <Popover.Content ref={contentRef} w="auto" maxW="560px" outlineColor="border.emphasized">
            <TimerangePickerPanel
              timerange={timerange}
              filterText={filterText}
              // Only the arrow-nav index is forced onto the list; otherwise it
              // highlights the preset matching the *draft*, so editing the
              // calendar (custom range) clears the highlight.
              activeIndex={navIndex ?? undefined}
              listboxId={listboxId}
              onApply={handleApply}
              onCancel={() => setOpen(false)}
            />
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
};
