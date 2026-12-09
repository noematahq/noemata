import { Box, HStack, Icon, Menu, Portal, Stack, Text, type StackProps } from '@chakra-ui/react';
import { forwardRef } from 'react';
import { LuBan, LuChevronDown, LuCopy, LuEye, LuEyeOff, LuFilter } from 'react-icons/lu';
import { LegendEntryText, type LegendEntry } from '../util/legend_strip.tsx';
import { useRowOverflow } from '../util/use_row_overflow.ts';

/**
 * The actions a legend entry's quick menu offers. "Only show" / "Hide" are local
 * series-visibility toggles; `onFilter` (present only when the series resolves to
 * a filterable view column) adds a query filter to the frame's FilterContext;
 * "Copy" writes the category value to the clipboard.
 */
export interface LegendActions {
  onOpenChange?: (open: boolean) => void;
  filtersPending?: boolean;
  /** Isolate this series (hide every other). */
  onOnlyShow: (label: string) => void;
  /** Hide this series (show every other). */
  onHide: (label: string) => void;
  /**
   * Toggle a `column = value` (eq) / `column != value` (neq) filter, when
   * available — applying an already-active predicate removes it.
   */
  onFilter?: (label: string, operator: 'eq' | 'neq') => void;
  /** Whether this entry's predicate is currently applied. Set iff `onFilter` is. */
  isFiltered?: (label: string, operator: 'eq' | 'neq') => boolean;
  /** Copy this category value. */
  onCopy: (label: string) => void;
}

interface PlotLegendProps {
  entries: LegendEntry[];
  /** The selected series, or `null` for "all selected" (none dimmed). */
  selected: ReadonlySet<string> | null;
  /** The series under the pointer (highlight it, dim the rest), or `null`. */
  onHover: (label: string | null) => void;
  /** Per-entry quick-menu actions. */
  actions: LegendActions;
  /** A row of swatches (top / bottom) or a column (right). */
  orientation?: 'horizontal' | 'vertical';
}

/** What every legend entry looks like, regardless of where it's rendered. */
interface LegendProps {
  entries: LegendEntry[];
  selected: ReadonlySet<string> | null;
  onHover: (label: string | null) => void;
  actions: LegendActions;
}

/**
 * A colour swatch and its label — the shared body of every legend entry (inline
 * button and overflow-menu item alike). `lineHeight` is pinned to `tight` (12px)
 * so the height is governed by the swatch, not by an inherited line-height; otherwise
 * the prose container that wraps notebook cells (`lineHeight: tall`) would
 * inflate it. A deselected entry dims its swatch and strikes the label.
 */
function LegendSwatch({ entry, isSelected }: { entry: LegendEntry; isSelected: boolean }) {
  return (
    <>
      <Box
        boxSize="3"
        borderRadius="xs"
        bg={entry.color}
        flexShrink={0}
        opacity={isSelected ? 1 : 0.4}
      />
      <LegendEntryText
        entry={entry}
        lineHeight="tight"
        color="fg.muted"
        whiteSpace="nowrap"
        textDecoration={isSelected ? 'none' : 'line-through'}
      />
    </>
  );
}

/**
 * Dispatch a legend menu selection. Wired to `Menu.Root onSelect` rather than
 * per-item `onClick`: the menu item re-dispatches a synthetic click on
 * pointerup, so `onClick` fires twice — which cancels a toggle action (the
 * filter/exclude pills) right back out.
 */
function legendMenuSelect(label: string, actions: LegendActions) {
  return ({ value }: { value: string }) => {
    switch (value) {
      case 'only-show':
        actions.onOnlyShow(label);
        break;
      case 'hide':
        actions.onHide(label);
        break;
      case 'filter':
        actions.onFilter?.(label, 'eq');
        break;
      case 'exclude':
        actions.onFilter?.(label, 'neq');
        break;
      case 'copy':
        actions.onCopy(label);
        break;
    }
  };
}

/**
 * The menu items every legend entry exposes — shared by the inline item's menu
 * and each overflow entry's submenu. Filter / exclude appear only when the
 * series resolves to a filterable view column (`actions.onFilter`). Selection
 * is handled by the owning `Menu.Root`'s {@link legendMenuSelect}.
 */
function LegendMenuItems({ label, actions }: { label: string; actions: LegendActions }) {
  return (
    <>
      <Menu.Item value="only-show">
        <LuEye />
        Only show this
      </Menu.Item>
      <Menu.Item value="hide">
        <LuEyeOff />
        Hide this series
      </Menu.Item>
      {actions.filtersPending && (
        <Menu.Item value="loading-filters" disabled>
          Loading filters…
        </Menu.Item>
      )}
      {actions.onFilter && (
        <>
          <Menu.Item value="filter">
            <LuFilter />
            {actions.isFiltered?.(label, 'eq') ? 'Remove filter' : 'Filter to this value'}
          </Menu.Item>
          <Menu.Item value="exclude">
            <LuBan />
            {actions.isFiltered?.(label, 'neq') ? 'Remove exclusion' : 'Exclude this value'}
          </Menu.Item>
        </>
      )}
      <Menu.Item value="copy">
        <LuCopy />
        Copy value
      </Menu.Item>
    </>
  );
}

interface LegendButtonProps {
  entry: LegendEntry;
  isSelected: boolean;
  onHover?: (label: string | null) => void;
}

/**
 * An interactive legend entry: hovering previews it, clicking opens its quick
 * menu (the primary "only show" isolate now lives there). Forwards ref + props
 * so `Menu.Trigger asChild` can wire the open handlers onto the button.
 */
const LegendButton = forwardRef<HTMLDivElement, LegendButtonProps & StackProps>(
  function LegendButton({ entry, isSelected, onHover, ...rest }, ref) {
    return (
      <HStack
        as="button"
        ref={ref}
        gap="xs"
        px="2xs"
        flexShrink={0}
        borderRadius="xs"
        layerStyle="interactive"
        onPointerEnter={() => onHover?.(entry.label)}
        {...rest}
      >
        <LegendSwatch entry={entry} isSelected={isSelected} />
      </HStack>
    );
  },
);

/** An inline legend entry that opens its quick menu on click. */
function LegendItemMenu({
  entry,
  isSelected,
  onHover,
  actions,
}: {
  entry: LegendEntry;
  isSelected: boolean;
  onHover: (label: string | null) => void;
  actions: LegendActions;
}) {
  return (
    <Menu.Root
      size="sm"
      onExitComplete={() => onHover(null)}
      onOpenChange={({ open }) => actions.onOpenChange?.(open)}
      onSelect={legendMenuSelect(entry.label, actions)}
    >
      <Menu.Trigger asChild>
        <LegendButton entry={entry} isSelected={isSelected} onHover={onHover} />
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content>
            <LegendMenuItems label={entry.label} actions={actions} />
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

/**
 * The "+N" chip that opens the overflow menu; also the measuring stand-in.
 * Forwards ref + props so `Menu.Trigger asChild` can wire its open handlers onto
 * the underlying button.
 */
const OverflowTrigger = forwardRef<HTMLDivElement, StackProps & { count: number }>(
  function OverflowTrigger({ count, ...rest }, ref) {
    return (
      <HStack
        as="button"
        ref={ref}
        gap="2xs"
        px="2xs"
        flexShrink={0}
        borderRadius="xs"
        layerStyle="interactive"
        color="fg.muted"
        {...rest}
      >
        <Text fontSize="xs" lineHeight="tight" whiteSpace="nowrap">
          +{count}
        </Text>
        <Icon size="2xs">
          <LuChevronDown />
        </Icon>
      </HStack>
    );
  },
);

/**
 * The "+N" trigger and its menu of the entries that didn't fit. Each entry is a
 * submenu opening the same quick-menu actions as an inline item, so an
 * overflowed series stays as capable as a visible one.
 */
function OverflowMenu({ entries, selected, onHover, actions }: LegendProps) {
  return (
    <Menu.Root size="sm" onExitComplete={() => onHover(null)}>
      <Menu.Trigger asChild>
        <OverflowTrigger count={entries.length} />
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content maxH="80" overflowY="auto" onPointerLeave={() => onHover(null)}>
            {entries.map((entry) => (
              <Menu.Root
                size="sm"
                key={entry.label}
                positioning={{ placement: 'left-start', gutter: 0 }}
                onOpenChange={({ open }) => actions.onOpenChange?.(open)}
                onSelect={legendMenuSelect(entry.label, actions)}
              >
                <Menu.TriggerItem onPointerEnter={() => onHover(entry.label)}>
                  <LegendSwatch
                    entry={entry}
                    isSelected={selected === null || selected.has(entry.label)}
                  />
                </Menu.TriggerItem>
                <Portal>
                  <Menu.Positioner>
                    <Menu.Content>
                      <LegendMenuItems label={entry.label} actions={actions} />
                    </Menu.Content>
                  </Menu.Positioner>
                </Portal>
              </Menu.Root>
            ))}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

/**
 * Horizontal legend that stays a single row: it shows as many items as fit and
 * collapses the rest behind a "+N" menu. A hidden measuring row renders every
 * item and the widest trigger so {@link useRowOverflow} can calculate the split.
 */
function HorizontalLegend({ entries, selected, onHover, actions }: LegendProps) {
  const labelsKey = entries.map((entry) => entry.label).join('\u0000');
  const { rowRef: ref, measureRef, measuring, shown } = useRowOverflow(labelsKey, entries.length);
  const overflow = entries.slice(shown);

  return (
    <Box position="relative" px="sm" py="xs" onPointerLeave={() => onHover(null)}>
      <HStack ref={ref} gap="md" align="center" overflow="hidden">
        {entries.slice(0, shown).map((entry) => (
          <LegendItemMenu
            key={entry.label}
            entry={entry}
            isSelected={selected === null || selected.has(entry.label)}
            onHover={onHover}
            actions={actions}
          />
        ))}
        {overflow.length > 0 && (
          <OverflowMenu
            entries={overflow}
            selected={selected}
            onHover={onHover}
            actions={actions}
          />
        )}
      </HStack>
      {/* Measure every item + the widest trigger once per label set, off-screen. */}
      {measuring && (
        <HStack
          ref={measureRef}
          gap="md"
          position="absolute"
          top="0"
          left="0"
          visibility="hidden"
          pointerEvents="none"
          aria-hidden
        >
          {entries.map((entry) => (
            <LegendButton key={entry.label} entry={entry} isSelected />
          ))}
          <OverflowTrigger count={entries.length} />
        </HStack>
      )}
    </Box>
  );
}

/** Vertical legend (placed beside the chart): a scrolling column of entries. */
function VerticalLegend({ entries, selected, onHover, actions }: LegendProps) {
  return (
    <Stack
      direction="column"
      gap="md"
      px="sm"
      py="xs"
      align="flex-start"
      overflowY="auto"
      onPointerLeave={() => onHover(null)}
    >
      {entries.map((entry) => (
        <LegendItemMenu
          key={entry.label}
          entry={entry}
          isSelected={selected === null || selected.has(entry.label)}
          onHover={onHover}
          actions={actions}
        />
      ))}
    </Stack>
  );
}

/**
 * Interactive legend for `@element/plot`. Each swatch is a button that opens a
 * quick menu: "Only show this" / "Hide this series" isolate or drop the series
 * locally (the chart re-renders with the matching data and colours, so legend
 * and marks stay in lockstep without touching the SVG), and — when the series
 * resolves to a filterable view column — "Filter to" / "Exclude this value" add
 * a query filter to the frame. Hovering an entry highlights it.
 *
 * Horizontal legends stay a single row, overflowing into a "+N" menu whose
 * entries open the same actions as a submenu; vertical legends (placed beside
 * the chart) stack and scroll.
 */
export function PlotLegend({
  entries,
  selected,
  onHover,
  actions,
  orientation = 'horizontal',
}: PlotLegendProps) {
  if (entries.length === 0) {
    return null;
  }
  const Legend = orientation === 'horizontal' ? HorizontalLegend : VerticalLegend;
  return <Legend entries={entries} selected={selected} onHover={onHover} actions={actions} />;
}
