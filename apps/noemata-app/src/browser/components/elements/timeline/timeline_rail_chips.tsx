import { Box, chakra, HStack, Icon, Menu, Portal, Text } from '@chakra-ui/react';
import { forwardRef, type ComponentProps } from 'react';
import { LuChevronDown } from 'react-icons/lu';
import type { TimelineChip } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';
import { useRowOverflow } from '../util/use_row_overflow.ts';
import { TIMELINE_SEVERITY_COLOR } from './timeline_severity.ts';

/** The bordered button that the chips and the overflow trigger share. */
const ChipFrame = forwardRef<HTMLButtonElement, ComponentProps<typeof chakra.button>>(
  function ChipFrame(props, ref) {
    return (
      <chakra.button
        ref={ref}
        type="button"
        position="relative"
        display="flex"
        alignItems="center"
        flexShrink={0}
        gap="xs"
        height="5"
        paddingLeft="sm"
        paddingRight="xs"
        borderWidth="1px"
        borderColor="border.emphasized"
        bg="bg"
        layerStyle="interactive"
        {...props}
      />
    );
  },
);

/** Renders a chip's label and count, striking the label when the chip is hidden. */
function ChipText({ chip, off }: { chip: TimelineChip; off: boolean }) {
  return (
    <>
      <Text
        fontSize="xs"
        whiteSpace="nowrap"
        color={off ? 'fg.subtle' : 'fg'}
        textDecoration={off ? 'line-through' : undefined}
      >
        {chip.label}
      </Text>
      {chip.count !== undefined && (
        <Text fontSize="xs" color="fg.muted">
          {chip.count}
        </Text>
      )}
    </>
  );
}

/** A toggle chip with the 2 px severity bar on its left edge. */
function Chip({
  chip,
  off,
  ...rest
}: { chip: TimelineChip; off: boolean } & ComponentProps<typeof chakra.button>) {
  return (
    <ChipFrame aria-pressed={!off} {...rest}>
      <Box
        position="absolute"
        style={{
          left: -1,
          top: -1,
          bottom: -1,
          width: 2,
          background: off ? undefined : TIMELINE_SEVERITY_COLOR[chip.severity],
        }}
      />
      <ChipText chip={chip} off={off} />
    </ChipFrame>
  );
}

/** The "+N" chip that opens the menu of overflow chips. */
const OverflowTrigger = forwardRef<
  HTMLButtonElement,
  { count: number } & ComponentProps<typeof chakra.button>
>(function OverflowTrigger({ count, ...rest }, ref) {
  return (
    <ChipFrame ref={ref} gap="2xs" color="fg.muted" aria-label={`${count} more`} {...rest}>
      <Text fontSize="xs" whiteSpace="nowrap">
        +{count}
      </Text>
      <Icon size="2xs">
        <LuChevronDown />
      </Icon>
    </ChipFrame>
  );
});

interface RailChipsProps {
  chips: readonly TimelineChip[];
  /** Labels of the chips currently hidden. */
  hidden: ReadonlySet<string>;
  onToggle: (chip: TimelineChip) => void;
  /** The hovered chip, or `null` when the pointer or focus leaves it. */
  onHover: (chip: TimelineChip | null) => void;
}

/**
 * Lists chips that do not fit on the row. Selecting an entry toggles its chip
 * and keeps the menu open.
 */
function OverflowMenu({ chips, hidden, onToggle, onHover }: RailChipsProps) {
  return (
    <Menu.Root
      size="sm"
      closeOnSelect={false}
      onExitComplete={() => onHover(null)}
      // Menu item `onClick` fires twice here and would undo the toggle.
      onSelect={({ value }) => {
        const chip = chips.find((candidate) => candidate.label === value);
        if (chip) {
          onToggle(chip);
        }
      }}
    >
      <Menu.Trigger asChild>
        <OverflowTrigger count={chips.length} />
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content maxH="80" overflowY="auto" onPointerLeave={() => onHover(null)}>
            {chips.map((chip) => {
              const off = hidden.has(chip.label);
              return (
                <Menu.CheckboxItem
                  key={chip.label}
                  value={chip.label}
                  checked={!off}
                  // Remove the check-mark indent; these entries show no check mark.
                  css={{ '&[data-type]': { paddingInlineStart: '1.5' } }}
                  onPointerEnter={() => onHover(chip)}
                  onFocus={() => onHover(chip)}
                >
                  <Box
                    alignSelf="stretch"
                    flexShrink={0}
                    style={{
                      width: 2,
                      background: off ? undefined : TIMELINE_SEVERITY_COLOR[chip.severity],
                    }}
                  />
                  <ChipText chip={chip} off={off} />
                </Menu.CheckboxItem>
              );
            })}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

/**
 * Renders one toggle chip per chips-table row above the rail. Each chip shows
 * its label, count, and severity bar. Selecting a chip hides its events on
 * this rail; hovering a chip fades groups outside its events. Chips that do
 * not fit move into a "+N" menu.
 */
export function RailChips({ chips, hidden, onToggle, onHover }: RailChipsProps) {
  const widthsKey = chips.map((chip) => `${chip.label}\u0000${chip.count ?? ''}`).join('\u0001');
  const { rowRef, measureRef, measuring, shown } = useRowOverflow(widthsKey, chips.length);
  if (chips.length === 0) {
    return null;
  }
  const overflow = chips.slice(shown);
  return (
    <Box position="relative" paddingBottom="xs">
      <HStack ref={rowRef} gap="sm" overflow="hidden">
        {chips.slice(0, shown).map((chip) => (
          <Chip
            key={chip.label}
            chip={chip}
            off={hidden.has(chip.label)}
            onClick={() => onToggle(chip)}
            onMouseEnter={() => onHover(chip)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(chip)}
            onBlur={() => onHover(null)}
          />
        ))}
        {overflow.length > 0 && (
          <OverflowMenu chips={overflow} hidden={hidden} onToggle={onToggle} onHover={onHover} />
        )}
      </HStack>
      {measuring && (
        <HStack
          ref={measureRef}
          gap="sm"
          position="absolute"
          top="0"
          left="0"
          visibility="hidden"
          pointerEvents="none"
          aria-hidden
        >
          {chips.map((chip) => (
            <Chip key={chip.label} chip={chip} off={false} tabIndex={-1} />
          ))}
          <OverflowTrigger count={chips.length} tabIndex={-1} />
        </HStack>
      )}
    </Box>
  );
}
