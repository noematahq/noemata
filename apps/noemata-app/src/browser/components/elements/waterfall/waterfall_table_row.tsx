import { memo, useCallback, useState } from 'react';
import { Badge, Box, chakra, Flex, Text } from '@chakra-ui/react';
import type {
  WaterfallEvent,
  WaterfallRowAriaHasPopup,
} from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import type { TreeGuide } from './compute_tree_guides.ts';
import type { WaterfallRow } from './waterfall.ts';
import { resolveHeader, TREE_STEP } from './waterfall.ts';
import type { WaterfallColors } from './waterfall_color.ts';
import { ORPHAN_PARENT_ID } from './build_waterfall_tree.ts';
import { WaterfallBar } from './waterfall_bar.tsx';
import { WaterfallGridLines } from './waterfall_axis.tsx';
import { WaterfallTooltipPopover } from './waterfall_tooltip.tsx';
import { WaterfallTreeGuides } from './waterfall_tree_guides.tsx';

export interface WaterfallTableRowProps {
  row: WaterfallRow;
  viewStart: number;
  viewEnd: number;
  chartWidth: number;
  headerWidth: number;
  /** Uniform row height — taller once any span carries a subtitle. */
  rowHeight: number;
  /**
   * Whether the waterfall renders a subtitle line. Decided for the whole
   * waterfall, so a span with none of its own still renders the blank line.
   */
  isTwoLine: boolean;
  /** Resolved span and phase colours for the whole waterfall. */
  colors: WaterfallColors;
  isNested: boolean;
  /** Zebra striping flag (alternating row background). */
  isOdd: boolean;
  /** Precomputed hierarchy guides for this row (empty for roots / flat display). */
  treeGuides: TreeGuide;
  hoverX: number | null;
  hoveredId: string | null;
  onHover: (id: string | null) => void;
  isCollapsed: boolean;
  isExpandedCollapsed: boolean;
  /** All descendants in the full tree */
  totalCount: number;
  onHeaderClick?: (event: WaterfallEvent) => void;
  onBarClick?: (event: WaterfallEvent) => void;
  /** ARIA `aria-haspopup` for the row, when the block authored a `click`. */
  rowAriaHasPopup?: WaterfallRowAriaHasPopup;
  /** Whether this row's detail surface (the `click` drawer) is currently open. */
  isDetailOpen?: boolean;
  onToggleCollapse: (eventId: string) => void;
  onToggleExpandCollapsed: (eventId: string) => void;
}

export const WaterfallTableRow = memo(function WaterfallTableRow({
  row,
  viewStart,
  viewEnd,
  chartWidth,
  headerWidth,
  rowHeight,
  isTwoLine,
  colors,
  isNested,
  isOdd,
  treeGuides,
  hoverX,
  hoveredId,
  onHover,
  isCollapsed,
  isExpandedCollapsed,
  totalCount,
  onHeaderClick,
  onBarClick,
  rowAriaHasPopup,
  isDetailOpen,
  onToggleCollapse,
  onToggleExpandCollapsed,
}: WaterfallTableRowProps) {
  const header = resolveHeader(row.event.header);
  const bar = colors.span(header.color);
  const isHovered = hoveredId === row.event.id;

  /**
   * The span tooltip follows the cursor across the **whole** row — label and
   * bar alike, since a truncated label or subtitle needs reading in full
   * too. It lives here rather than on each half so that crossing between them
   * never unmounts it: the pointer stays inside this element, so no
   * leave/enter pair fires and the popover doesn't replay its open animation.
   */
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

  const handleIconClick = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (row.kind === 'collapsed') {
        onToggleExpandCollapsed(row.event.id);
      } else if (row.hasChildren) {
        onToggleCollapse(row.event.id);
      }
    },
    [row, onToggleCollapse, onToggleExpandCollapsed],
  );

  const handleHeaderClick = useCallback(
    () => onHeaderClick?.(row.event),
    [onHeaderClick, row.event],
  );

  const hasToggle = (isNested && row.hasChildren) || row.kind === 'collapsed';
  const showBadge = totalCount > 0 && (isCollapsed || row.kind === 'collapsed');
  const isRepeatedGroup = row.kind === 'collapsed';
  const iconChar =
    row.kind === 'collapsed' ? (isExpandedCollapsed ? '▾' : '▸') : isCollapsed ? '▸' : '▾';
  const isOrphanParent = row.event.id === ORPHAN_PARENT_ID;
  const suppressBar = (row.kind === 'collapsed' && isExpandedCollapsed) || isOrphanParent;

  const handleMouseEnter = useCallback(
    (event: React.MouseEvent) => {
      onHover(row.event.id);
      setTooltipPos({ x: event.clientX, y: event.clientY });
    },
    [onHover, row.event.id],
  );
  const handleMouseMove = useCallback((event: React.MouseEvent) => {
    setTooltipPos({ x: event.clientX, y: event.clientY });
  }, []);
  const handleMouseLeave = useCallback(() => {
    onHover(null);
    setTooltipPos(null);
  }, [onHover]);

  // Resting zebra stripe with a slightly stronger hover that stays visible over it.
  const hoverBg = 'bg.muted';
  const restHeaderBg = isOdd ? 'bg.subtle' : 'bg';
  const restChartBg = isOdd ? 'bg.subtle' : 'transparent';

  return (
    <Flex
      h={`${rowHeight}px`}
      colorPalette={bar.palette}
      onMouseEnter={handleMouseEnter}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      flexShrink={0}
    >
      {/* Header cell — tree guides, toggle, label */}
      <Flex
        w={`${headerWidth}px`}
        minW={`${headerWidth}px`}
        maxW={`${headerWidth}px`}
        bg={isDetailOpen ? 'bg.emphasized' : isHovered ? hoverBg : restHeaderBg}
        zIndex={1}
        cursor={onHeaderClick ? 'pointer' : 'default'}
        overflow="hidden"
        transition="background-color 0.1s"
        onClick={handleHeaderClick}
        aria-haspopup={onHeaderClick ? rowAriaHasPopup : undefined}
        align="center"
        h={`${rowHeight}px`}
        pr="sm"
        position="relative"
        flexShrink={0}
      >
        {/* Hierarchy lines overlaying the indent gutter. */}
        <WaterfallTreeGuides verticals={treeGuides} />
        {/* Indent gutter (in flow, under the lines). */}
        <Box w={`${treeGuides.length * TREE_STEP}px`} flexShrink={0} />
        {/* Toggle column — the guide elbow points at its left edge. */}
        <Box w={`${TREE_STEP}px`} h="100%" flexShrink={0}>
          {hasToggle && (
            <chakra.button
              type="button"
              aria-label={isCollapsed ? 'Expand' : 'Collapse'}
              onClick={handleIconClick}
              layerStyle="interactive"
              display="flex"
              alignItems="center"
              justifyContent="center"
              w="100%"
              h="100%"
              borderRadius="xs"
              color="fg.muted"
              fontSize="xs"
              lineHeight="1"
            >
              {iconChar}
            </chakra.button>
          )}
        </Box>

        {/* Label, with the subtitle stacked under it when the waterfall
            carries one — both truncate independently, and the row's tooltip
            is what reads either of them in full. */}
        <Box flex={1} minW={0} ml="2xs" overflow="hidden">
          <Text
            as="div"
            overflow="hidden"
            textOverflow="ellipsis"
            whiteSpace="nowrap"
            fontSize="sm"
            fontFamily="mono"
            lineHeight="short"
          >
            {header.label}
          </Text>
          {isTwoLine && (
            <Text
              as="div"
              overflow="hidden"
              textOverflow="ellipsis"
              whiteSpace="nowrap"
              fontSize="xs"
              color="fg.subtle"
              lineHeight="short"
            >
              {header.subtitle}
            </Text>
          )}
        </Box>

        {showBadge && (
          <Badge
            ml="sm"
            size="xs"
            variant="subtle"
            colorPalette="gray"
            flexShrink={0}
            fontVariantNumeric="tabular-nums"
          >
            {isRepeatedGroup ? `↻ ${totalCount}` : totalCount}
          </Badge>
        )}

        {isOrphanParent && (
          <Badge ml="sm" size="xs" variant="subtle" colorPalette="orange" flexShrink={0}>
            ⚠
          </Badge>
        )}
      </Flex>

      {/* Chart cell */}
      <Box
        flex={1}
        minW={0}
        h={`${rowHeight}px`}
        overflow="hidden"
        bg={isDetailOpen ? 'bg.emphasized' : isHovered ? hoverBg : restChartBg}
        transition="background-color 0.1s"
      >
        <Box position="relative" w="100%" h={`${rowHeight}px`} overflow="hidden">
          <WaterfallGridLines width={chartWidth} />
          {!suppressBar && (
            <WaterfallBar
              row={row}
              viewStart={viewStart}
              viewEnd={viewEnd}
              accentColor={bar.fill}
              accentContrast={bar.ink}
              isHovered={isHovered}
              colors={colors}
              onBarClick={onBarClick}
            />
          )}
          {hoverX !== null && (
            <Box
              position="absolute"
              left={`${hoverX}px`}
              top={0}
              bottom={0}
              w="1px"
              bg="border"
              pointerEvents="none"
              zIndex={1}
            />
          )}
        </Box>
      </Box>

      {tooltipPos && <WaterfallTooltipPopover row={row} position={tooltipPos} />}
    </Flex>
  );
});
