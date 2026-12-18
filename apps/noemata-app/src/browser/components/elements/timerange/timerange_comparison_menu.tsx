import { Box, Menu, Portal } from '@chakra-ui/react';
import { useCallback, useMemo } from 'react';
import { LuChevronDown, LuHistory } from 'react-icons/lu';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import { formatTimeInterval } from '@noemata/std/resolution.ts';
import { parseComparison } from '@noemata/std/timerange/timerange_comparison.ts';
import type { ElementTimerangeComparison } from '@noemata/frames/shared/blocks/nodes/blocks/timerange/timerange_element.ts';
import { AttachedSelectButton } from '../../../ui/attached_controls.tsx';
import { formatComparisonOptionLabel } from './timerange_format.ts';

const OFF = 'off';

/**
 * The time picker's glyph size: its clock and chevron are 14px (`3.5`) input
 * adornments, and the button recipe would draw these larger.
 */
const GLYPH_CSS = { '& svg': { boxSize: '3.5' } } as const;

interface TimerangeComparisonMenuProps extends ElementTimerangeComparison {
  /** The selected comparison offset, or `undefined` when the comparison is off. */
  value: TimeInterval | undefined;
  /** Whether the picker popover is open; the trigger then leaves the tab order. */
  open: boolean;
}

/**
 * The comparison dropdown attached to the timerange trigger. It lists "Off",
 * the offsets available for the window, and the selected offset when the
 * available offsets don't include it.
 */
export function TimerangeComparisonMenu({
  value,
  options,
  setComparison,
  open,
}: TimerangeComparisonMenuProps) {
  const selected = value === undefined ? OFF : formatTimeInterval(value);
  const items = useMemo(() => {
    const keyed = options.map((offset) => ({ key: formatTimeInterval(offset), offset }));
    return value === undefined || keyed.some(({ key }) => key === selected)
      ? keyed
      : [...keyed, { key: selected, offset: value }];
  }, [options, value, selected]);

  const handleSelect = useCallback(
    ({ value: next }: { value: string | null }) => {
      setComparison(next === null || next === OFF ? undefined : parseComparison(next));
    },
    [setComparison],
  );

  return (
    <Menu.Root trigger="select" positioning={{ placement: 'bottom-start' }}>
      <Menu.Trigger asChild>
        <AttachedSelectButton
          size="sm"
          gap="sm"
          tabIndex={open ? -1 : undefined}
          color={value === undefined ? 'fg.muted' : undefined}
          css={GLYPH_CSS}
        >
          <Box as="span" display="flex" color="fg.muted">
            <LuHistory />
          </Box>
          {value === undefined ? 'Compare' : formatComparisonOptionLabel(value)}
          <Box as="span" display="flex" color="fg.subtle">
            <LuChevronDown />
          </Box>
        </AttachedSelectButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content>
            <Menu.RadioItemGroup value={selected} onValueChange={handleSelect}>
              <Menu.RadioItem value={OFF}>
                Off
                <Menu.ItemIndicator marginLeft="auto" />
              </Menu.RadioItem>
              {items.map(({ key, offset }) => (
                <Menu.RadioItem key={key} value={key}>
                  {formatComparisonOptionLabel(offset)}
                  <Menu.ItemIndicator marginLeft="auto" />
                </Menu.RadioItem>
              ))}
            </Menu.RadioItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
