import { Box, chakra, Flex, HStack, Text } from '@chakra-ui/react';
import { memo, useCallback, useId, useMemo, useState } from 'react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type {
  ElementWaffle,
  WaffleCell,
} from '@noemata/frames/shared/blocks/nodes/blocks/waffle/waffle_element.ts';
import type {
  WaffleFillOrigin,
  WaffleShape,
} from '@noemata/frames-schema/blocks/nodes/blocks/waffle/waffle_schema.ts';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type {
  FieldFilterTarget,
  ScopedFieldFilterRequest,
} from '@noemata/frames-schema/blocks/field_filter.ts';
import { fieldFilterLabel } from '@noemata/frames/shared/blocks/runtime/use_field_filter.ts';
import { getFormatter, type NumberFormatter } from '@noemata/format/format_utils.ts';
import { BODY_SIZING } from '../util/body_sizing.ts';
import { useDimensions } from '../util/use_dimensions.ts';
import { LegendEntryText, LegendStripEntry, type LegendEntry } from '../util/legend_strip.tsx';
import { LinkOverlay } from '../util/link_overlay.tsx';
import { LinkAnchorContext, type LinkAnchorProps } from '../link/link_anchor_context.tsx';
import { claimPeekClick, peekClickHandler, STRETCHED_LINK_CSS } from '../util/stretched_link.ts';
import { CursorTooltip } from '../util/cursor_tooltip.tsx';
import { ChartTooltip, type ChartTooltipRow } from '../util/chart_tooltip.tsx';
import { formatColorValue } from '../hierarchy/format_color_value.ts';
import { useColorMode } from '../../../ui/color_mode/use_color_mode.ts';
import { buildWaffleColor, WAFFLE_MUTED_FILL } from './waffle_color.ts';
import { cellPosition, latticeFor, layoutWaffle, type WaffleLayout } from './waffle_layout.ts';

const HEADER_HEIGHT = 20;
const MIN_CELL = 12;
const MAX_CELL = 56;
const SECTION_GAP_X = 16;
const SECTION_GAP_Y = 12;

/** Hover pops the glyph slightly above its neighbours (the cell raises its z-index). */
const HOVER_SCALE = 1.06;

/**
 * Room kept inside the clipping body for the hover lift. A hovered cell scales
 * by {@link HOVER_SCALE} about its centre, so it grows past its slot by half
 * the gain on every side — and a cell flush against the body's edge would have
 * that overhang cut off. Sized for the largest cell (`MAX_CELL`), so it covers
 * every cell size the layout picks.
 */
const HOVER_OVERHANG = Math.ceil((MAX_CELL * (HOVER_SCALE - 1)) / 2);

/** Outline width of a cell at rest and while hovered. */
const CELL_STROKE = 1;
const CELL_STROKE_HOVER = 2;

/**
 * Inset of the cell geometry inside its box — half the widest stroke it will
 * carry, so the hovered outline still fits. A stroke straddles its path, so an
 * inset sized for the resting width leaves the hovered one hanging half a pixel
 * outside on every side.
 */
const CELL_INSET = CELL_STROKE_HOVER / 2;

/**
 * Cell outlines derive from the fill: a slightly darker rim keeps every cell
 * crisp, and seams adjacent same-coloured cells apart in a contiguous
 * (`gap: 0`) packing. Mixed with CSS `color-mix` — not parsed in JS — so it
 * also darkens `var(--…)` token fills (an authored categorical `range`), which
 * a string-parsing shade would silently return unchanged. Hover deepens +
 * thickens it.
 */
const strokeFor = (fill: string, hovered: boolean): string =>
  `color-mix(in srgb, ${fill} ${hovered ? 55 : 80}%, black)`;

const TRACK_FILL = 'var(--chakra-colors-bg-muted)';

const TEXT_ANCHOR: LinkAnchorProps = { appearance: 'text' };

/**
 * Truncates a group link like the plain label. The ellipsis applies to the
 * link's text paragraph, so the anchor and the paragraph both clip to one line.
 */
const TRUNCATED_LINK_CSS = {
  '& a': { display: 'block', maxWidth: '100%' },
  '& a, & a *': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
} as const;
const LEGEND_GLYPH = 'var(--chakra-colors-fg-muted)';

/** One placed cell, precomputed so hover/tooltip re-renders stay cheap. */
interface RenderableWaffleCell {
  cell: WaffleCell;
  index: number;
  x: number;
  y: number;
  fill: string;
  /** Effective fill fraction; solid cells render without a track. */
  fraction: number;
}

/** A "+N more" chip occupying the slot after a section's last shown cell. */
interface OverflowChip {
  key: string;
  x: number;
  y: number;
  hidden: number;
}

export const WaffleComponent: ComponentElement<ElementWaffle> = (props) => {
  const {
    cells,
    groups,
    shape,
    gap,
    fillOrigin,
    colorScale,
    colorColumn,
    colorLabel,
    fillColumn,
    fillLabel,
    colorKind,
    colorFormat,
    totalCount,
    legend,
    onCellClick,
    cellAriaHasPopup,
    onGroupClick,
    groupAriaHasPopup,
    colorFilter,
    onToggleFilter,
    activeFilterLabels,
    children,
  } = props;

  const { colorMode } = useColorMode();
  const { ref, width: vpW, height: vpH } = useDimensions<HTMLDivElement>();
  const clipBase = useId();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

  const formatColor = useMemo(
    () => (colorFormat ? getFormatter(colorFormat) : null),
    [colorFormat],
  );

  const groupNames = useMemo(
    () => groups.flatMap((group) => (group.name === null ? [] : [group.name])),
    [groups],
  );
  const waffleColor = useMemo(
    () =>
      buildWaffleColor({
        cells,
        groupNames,
        hasColumn: colorColumn !== undefined,
        kind: colorKind,
        scale: colorScale,
        format: colorFormat,
        colorMode,
      }),
    [cells, groupNames, colorColumn, colorKind, colorScale, colorFormat, colorMode],
  );

  /** Kept cells per section, in the element's render order. */
  const keptPerGroup = useMemo(() => {
    const counts = new Map<string | null, number>();
    for (const cell of cells) {
      counts.set(cell.group, (counts.get(cell.group) ?? 0) + 1);
    }
    return counts;
  }, [cells]);

  const headerHeight = groups.length === 1 && groups[0]?.name === null ? 0 : HEADER_HEIGHT;

  const layout: WaffleLayout = useMemo(
    () =>
      layoutWaffle({
        // Lay out into a viewport shrunk by the hover overhang on each side;
        // the grid is then offset by it, so an edge cell can still scale up
        // without its outline reaching the clipping body's edge.
        width: Math.max(0, vpW - HOVER_OVERHANG * 2),
        height: Math.max(0, vpH - HOVER_OVERHANG * 2),
        sections: groups.map((group) => ({
          name: group.name,
          cells: keptPerGroup.get(group.name) ?? 0,
        })),
        shape,
        gap,
        minCell: MIN_CELL,
        maxCell: MAX_CELL,
        headerHeight,
        sectionGapX: SECTION_GAP_X,
        sectionGapY: SECTION_GAP_Y,
      }),
    [vpW, vpH, groups, keptPerGroup, shape, gap, headerHeight],
  );

  const lattice = useMemo(() => latticeFor(shape), [shape]);

  const { renderCells, chips } = useMemo(() => {
    const bySection = new Map(layout.sections.map((section) => [section.name, section]));
    const slotCounter = new Map<string | null, number>();
    const placed: RenderableWaffleCell[] = [];
    cells.forEach((cell, index) => {
      const section = bySection.get(cell.group);
      if (!section) {
        return;
      }
      const slot = slotCounter.get(cell.group) ?? 0;
      if (slot >= section.shown) {
        return;
      }
      slotCounter.set(cell.group, slot + 1);
      const pos = cellPosition(slot, section.columns, lattice, layout.cellWidth, gap);
      const fill =
        waffleColor.resolve(colorColumn !== undefined ? cell.colorValue : cell.group) ??
        WAFFLE_MUTED_FILL;
      placed.push({
        cell,
        index,
        x: section.x + pos.x,
        y: section.y + headerHeight + pos.y,
        fill,
        fraction: cell.fillFraction ?? 1,
      });
    });
    const overflowChips: OverflowChip[] = [];
    for (const group of groups) {
      const section = bySection.get(group.name);
      if (!section) {
        continue;
      }
      const hidden = group.count - section.shown;
      if (hidden <= 0) {
        continue;
      }
      const pos = cellPosition(section.shown, section.columns, lattice, layout.cellWidth, gap);
      overflowChips.push({
        key: `chip:${group.name ?? ''}`,
        x: section.x + pos.x,
        y: section.y + headerHeight + pos.y,
        hidden,
      });
    }
    return { renderCells: placed, chips: overflowChips };
  }, [cells, groups, layout, lattice, gap, headerHeight, waffleColor, colorColumn]);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    setTooltipPos({ x: e.clientX, y: e.clientY });
  }, []);
  // Seeds the tooltip position on entry — the container's move handler only
  // attaches while a cell is hovered, so the first frame needs a position too.
  const handleCellEnter = useCallback((id: string, clientX: number, clientY: number) => {
    setHoveredId(id);
    setTooltipPos({ x: clientX, y: clientY });
  }, []);
  const handleContainerLeave = useCallback(() => {
    setHoveredId(null);
    setTooltipPos(null);
  }, []);

  if (children?.empty) {
    return (
      <Flex direction="column" w="100%" h="100%">
        <Box {...BODY_SIZING.waffle}>{children.empty}</Box>
      </Flex>
    );
  }

  const hovered = hoveredId !== null ? renderCells.find((rc) => rc.cell.id === hoveredId) : null;
  const cellLinks = children?.cellLinks ?? null;
  const groupLinks = children?.groupLinks ?? null;

  return (
    <Flex direction="column" w="100%" h="100%">
      {legend && (
        <WaffleLegends
          colorLegend={waffleColor.legend}
          fillLabel={fillLabel ?? fillColumn}
          fillOrigin={fillOrigin}
          shape={shape}
          colorFilter={colorFilter}
          onToggleFilter={onToggleFilter}
          activeFilterLabels={activeFilterLabels}
        />
      )}
      <Box
        ref={ref}
        {...BODY_SIZING.waffle}
        position="relative"
        overflow="hidden"
        css={STRETCHED_LINK_CSS}
        // Cursor tracking only matters while a cell is hovered; leaving the
        // handler off otherwise keeps plain mouse traffic from re-rendering
        // the whole map.
        onMouseMove={hoveredId !== null ? handleMouseMove : undefined}
        onMouseLeave={handleContainerLeave}
      >
        {/* The grid, offset by the margin the layout reserved above. Headers
            and cells both position from layout coordinates, so one layer
            shifts them together. */}
        <Box position="absolute" top={`${HOVER_OVERHANG}px`} left={`${HOVER_OVERHANG}px`}>
          {headerHeight > 0 &&
            layout.sections.map((section) => {
              const groupIndex = groups.findIndex((group) => group.name === section.name);
              return (
                <SectionHeader
                  key={`header:${section.name ?? ''}`}
                  name={section.name}
                  count={groups[groupIndex]?.count ?? 0}
                  x={section.x}
                  y={section.y}
                  width={section.width}
                  ariaHasPopup={groupAriaHasPopup}
                  onClick={onGroupClick}
                  link={groupLinks?.[groupIndex]}
                />
              );
            })}
          {renderCells.map((rc) => (
            <WaffleCellBox
              key={rc.cell.id}
              rc={rc}
              shape={shape}
              fillOrigin={fillOrigin}
              width={layout.cellWidth}
              height={layout.cellHeight}
              clipId={`${clipBase}-${rc.index}`}
              hovered={hoveredId === rc.cell.id}
              ariaHasPopup={cellAriaHasPopup}
              onCellClick={onCellClick}
              linkNode={cellLinks?.[rc.index]}
              onEnter={handleCellEnter}
              onLeave={handleContainerLeave}
            />
          ))}
          {chips.map((chip) => (
            <Flex
              key={chip.key}
              position="absolute"
              top="0"
              left="0"
              align="center"
              justify="center"
              color="fg.muted"
              fontSize="2xs"
              title={`${chip.hidden} more`}
              style={{
                transform: `translate(${chip.x}px, ${chip.y}px)`,
                width: layout.cellWidth,
                height: layout.cellHeight,
              }}
            >
              +{chip.hidden > 999 ? '1k' : chip.hidden}
            </Flex>
          ))}
        </Box>
        {/* Cell- and group-scoped triggerable surfaces (e.g. a drawer); they portal themselves. */}
        <div hidden>
          {children?.detail}
          {children?.groupDetail}
        </div>
      </Box>
      {renderCells.length < totalCount && (
        <Text px="sm" py="xs" textStyle="caption" color="fg.muted">
          Showing {renderCells.length} of {totalCount} entities
        </Text>
      )}
      {hovered && tooltipPos && (
        <CursorTooltip clientX={tooltipPos.x} clientY={tooltipPos.y}>
          <ChartTooltip
            header={hovered.cell.label}
            rows={tooltipRows(
              hovered,
              {
                color: colorColumn === undefined ? undefined : (colorLabel ?? colorColumn),
                fill: fillColumn === undefined ? undefined : (fillLabel ?? fillColumn),
              },
              formatColor,
            )}
            footer={hovered.cell.group ?? undefined}
          />
        </CursorTooltip>
      )}
    </Flex>
  );
};

function tooltipRows(
  rc: RenderableWaffleCell,
  keys: { color?: string; fill?: string },
  formatColor: NumberFormatter | null,
): ChartTooltipRow[] {
  const rows: ChartTooltipRow[] = [];
  if (keys.color !== undefined) {
    const value = formatColorValue(rc.cell.colorValue, formatColor);
    rows.push({
      key: keys.color,
      value: value === '' ? 'N/A' : value,
      color: rc.fill,
      muted: value === '',
    });
  }
  if (keys.fill !== undefined) {
    rows.push({
      key: keys.fill,
      value: rc.cell.fillFraction === null ? 'N/A' : `${(rc.cell.fillFraction * 100).toFixed(0)}%`,
      muted: rc.cell.fillFraction === null,
    });
  }
  return rows;
}

/**
 * Pointy-top hexagon vertices for a cell box of `width` × `height`, inset by
 * {@link CELL_INSET} so the stroke stays inside the box.
 */
function hexVertices(width: number, height: number): ReadonlyArray<readonly [number, number]> {
  const w = width;
  const h = height;
  return [
    [w / 2, CELL_INSET],
    [w - CELL_INSET, h / 4],
    [w - CELL_INSET, (3 * h) / 4],
    [w / 2, h - CELL_INSET],
    [CELL_INSET, (3 * h) / 4],
    [CELL_INSET, h / 4],
  ];
}

function hexPoints(width: number, height: number): string {
  return hexVertices(width, height)
    .map(([x, y]) => `${x},${y}`)
    .join(' ');
}

/** The cell shape as an SVG element — the one spelling the glyph and legend share. */
function shapeNode(
  shape: WaffleShape,
  width: number,
  height: number,
  shapeProps: React.SVGProps<SVGRectElement & SVGPolygonElement>,
) {
  return shape === 'hex' ? (
    <polygon points={hexPoints(width, height)} {...shapeProps} />
  ) : (
    <rect
      x={CELL_INSET}
      y={CELL_INSET}
      width={Math.max(0, width - CELL_INSET * 2)}
      height={Math.max(0, height - CELL_INSET * 2)}
      rx={2}
      {...shapeProps}
    />
  );
}

interface WaffleCellBoxProps {
  rc: RenderableWaffleCell;
  shape: WaffleShape;
  fillOrigin: WaffleFillOrigin;
  width: number;
  height: number;
  clipId: string;
  hovered: boolean;
  ariaHasPopup?: TriggerableAriaHasPopup;
  onCellClick?: (cellId: string) => void;
  linkNode?: React.ReactNode;
  onEnter: (id: string, clientX: number, clientY: number) => void;
  onLeave: () => void;
}

/**
 * Memoized so a hover transition re-renders only the two affected cells, not
 * the whole map — every other prop is referentially stable across hover
 * renders.
 */
const WaffleCellBox = memo(function WaffleCellBox({
  rc,
  shape,
  fillOrigin,
  width,
  height,
  clipId,
  hovered,
  ariaHasPopup,
  onCellClick,
  linkNode,
  onEnter,
  onLeave,
}: WaffleCellBoxProps) {
  const hasLink = linkNode !== undefined && linkNode !== null;
  // A cell with a link and `onCellClick` is a peek: a link whose unmodified
  // click opens the triggerable.
  const clickable = onCellClick !== undefined && !hasLink;
  const interactive = clickable || hasLink;
  const glyph = (
    <WaffleGlyph
      shape={shape}
      fillOrigin={fillOrigin}
      width={width}
      height={height}
      fill={rc.fill}
      fraction={rc.fraction}
      clipId={clipId}
      hovered={hovered}
    />
  );
  return (
    <Box
      position="absolute"
      top="0"
      left="0"
      data-waffle-cell={rc.cell.entity}
      style={{
        transform: `translate(${rc.x}px, ${rc.y}px)`,
        width,
        height,
        // The hovered glyph grows past its slot; raise it above its neighbours.
        ...(hovered && { zIndex: 1 }),
      }}
      cursor={interactive ? 'pointer' : undefined}
      onMouseEnter={(e) => onEnter(rc.cell.id, e.clientX, e.clientY)}
      onMouseLeave={onLeave}
    >
      {clickable ? (
        <chakra.button
          type="button"
          aria-haspopup={ariaHasPopup}
          aria-label={rc.cell.label}
          onClick={() => onCellClick?.(rc.cell.id)}
          cursor="pointer"
          position="relative"
          display="block"
          w="100%"
          h="100%"
          p="0"
          border="none"
          bg="transparent"
        >
          {glyph}
        </chakra.button>
      ) : (
        <Box
          position="relative"
          w="100%"
          h="100%"
          aria-haspopup={onCellClick === undefined ? undefined : ariaHasPopup}
          onClick={
            onCellClick === undefined ? undefined : peekClickHandler(() => onCellClick(rc.cell.id))
          }
        >
          {glyph}
          {hasLink && <LinkOverlay>{linkNode}</LinkOverlay>}
        </Box>
      )}
    </Box>
  );
});

interface WaffleGlyphProps {
  shape: WaffleShape;
  fillOrigin: WaffleFillOrigin;
  width: number;
  height: number;
  fill: string;
  fraction: number;
  clipId: string;
  hovered: boolean;
}

/**
 * The cell's visual: an outline in a darker shade of the cell's own colour, a
 * muted track when the fill is partial, and the colour fill — a bottom-up
 * level, or a centred shape scaled by the share (area-true via √fraction).
 * Hover grows it slightly and deepens the rim.
 */
function WaffleGlyph({
  shape,
  fillOrigin,
  width,
  height,
  fill,
  fraction,
  clipId,
  hovered,
}: WaffleGlyphProps) {
  const partial = fraction < 1;
  const stroke = strokeFor(fill, hovered);
  const centered = fillOrigin === 'center';
  // Area-true inner shape: a 50% share reads as half the cell's area.
  const centerScale = Math.sqrt(Math.max(0, fraction));
  return (
    <svg
      width={width}
      height={height}
      style={{
        display: 'block',
        overflow: 'visible',
        transform: `scale(${hovered ? HOVER_SCALE : 1})`,
        transformOrigin: 'center',
        transition: 'transform var(--chakra-durations-fast) ease-out',
      }}
      aria-hidden="true"
    >
      {partial && !centered && (
        <defs>
          <clipPath id={clipId}>
            <rect x={0} y={height * (1 - fraction)} width={width} height={height * fraction} />
          </clipPath>
        </defs>
      )}
      {partial && shapeNode(shape, width, height, { fill: TRACK_FILL })}
      {partial && centered ? (
        <g
          transform={`translate(${width / 2}, ${height / 2}) scale(${centerScale}) translate(${-width / 2}, ${-height / 2})`}
        >
          {shapeNode(shape, width, height, { fill })}
        </g>
      ) : (
        shapeNode(shape, width, height, { fill, ...(partial && { clipPath: `url(#${clipId})` }) })
      )}
      {shapeNode(shape, width, height, {
        fill: 'none',
        stroke,
        strokeWidth: hovered ? CELL_STROKE_HOVER : CELL_STROKE,
      })}
    </svg>
  );
}

interface SectionHeaderProps {
  name: string | null;
  count: number;
  x: number;
  y: number;
  width: number;
  ariaHasPopup?: TriggerableAriaHasPopup;
  onClick?: (name: string) => void;
  /** Inline link rendered as the label. */
  link?: React.ReactNode;
}

/**
 * A group's label and size. The label truncates to the section width and shows
 * the full name on hover. A link renders inline as the label, and degrades to
 * plain text when its target is empty. A label with a link and `onClick` is a
 * peek: an unmodified click on the anchor opens the triggerable, and the anchor
 * is the tab stop, so only a label without a link takes the button role.
 */
function SectionHeader({
  name,
  count,
  x,
  y,
  width,
  ariaHasPopup,
  onClick,
  link,
}: SectionHeaderProps) {
  const hasLink = name !== null && link !== undefined && link !== null;
  const click = name === null || onClick === undefined ? undefined : () => onClick(name);
  const activate = hasLink ? undefined : click;
  return (
    <HStack
      position="absolute"
      top="0"
      left="0"
      gap="xs"
      align="baseline"
      title={name ?? undefined}
      cursor={click !== undefined ? 'pointer' : undefined}
      style={{ transform: `translate(${x}px, ${y}px)`, width }}
      {...(click !== undefined && {
        'aria-haspopup': ariaHasPopup,
        onClick: (event: React.MouseEvent) => {
          const onAnchor = event.target instanceof Element && event.target.closest('a') !== null;
          if (!onAnchor || claimPeekClick(event)) {
            click();
          }
        },
      })}
      {...(activate !== undefined && {
        role: 'button',
        tabIndex: 0,
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activate();
          }
        },
      })}
    >
      {hasLink ? (
        <Box minW="0" css={TRUNCATED_LINK_CSS}>
          <LinkAnchorContext.Provider value={TEXT_ANCHOR}>{link}</LinkAnchorContext.Provider>
        </Box>
      ) : (
        <Text fontSize="xs" color="fg" truncate>
          {name ?? '—'}
        </Text>
      )}
      <Text fontSize="2xs" color="fg.muted" flexShrink={0}>
        ({count})
      </Text>
    </HStack>
  );
}

interface WaffleLegendsProps {
  colorLegend: LegendEntry[];
  fillLabel?: string;
  fillOrigin: WaffleFillOrigin;
  shape: WaffleShape;
  colorFilter?: FieldFilterTarget;
  onToggleFilter?: (request: ScopedFieldFilterRequest) => void;
  activeFilterLabels?: ReadonlySet<string>;
}

/**
 * A half-filled miniature of the cell glyph, showing what the `fill` share
 * encodes — a bottom-up level or a centred inner shape, matching `fillOrigin`.
 */
function FillLegendSwatch({
  shape,
  fillOrigin,
}: {
  shape: WaffleShape;
  fillOrigin: WaffleFillOrigin;
}) {
  const clipId = useId();
  const w = 12;
  const h = Math.round(w * latticeFor(shape).cellAspect);
  const filled = shapeNode(shape, w, h, { fill: LEGEND_GLYPH });
  return (
    <svg width={w} height={h} style={{ display: 'block', flexShrink: 0 }} aria-hidden="true">
      {fillOrigin === 'center' ? (
        <g
          transform={`translate(${w / 2}, ${h / 2}) scale(${Math.SQRT1_2}) translate(${-w / 2}, ${-h / 2})`}
        >
          {filled}
        </g>
      ) : (
        <>
          <defs>
            <clipPath id={clipId}>
              <rect x={0} y={h / 2} width={w} height={h / 2} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${clipId})`}>{filled}</g>
        </>
      )}
      {shapeNode(shape, w, h, { fill: 'none', stroke: LEGEND_GLYPH })}
    </svg>
  );
}

/**
 * The colour legend strip — filled swatches, clickable filters when the
 * colour column is filterable — plus a half-filled glyph for the `fill`
 * share when one is authored.
 */
function WaffleLegends({
  colorLegend,
  fillLabel,
  fillOrigin,
  shape,
  colorFilter,
  onToggleFilter,
  activeFilterLabels,
}: WaffleLegendsProps) {
  if (colorLegend.length === 0 && fillLabel === undefined) {
    return null;
  }
  const filterable = colorFilter !== undefined && onToggleFilter !== undefined;
  return (
    <HStack gap="md" px="sm" py="xs" flexWrap="wrap">
      {colorLegend.map((entry) => {
        if (!filterable) {
          return <LegendStripEntry key={entry.label} entry={entry} />;
        }
        const active =
          activeFilterLabels?.has(fieldFilterLabel(colorFilter.column, 'eq', entry.label)) ?? false;
        return (
          <chakra.button
            key={entry.label}
            type="button"
            display="flex"
            alignItems="center"
            gap="xs"
            layerStyle="interactive"
            borderRadius="xs"
            px="2xs"
            aria-pressed={active}
            onClick={() => onToggleFilter({ ...colorFilter, value: entry.label, operator: 'eq' })}
          >
            <Box boxSize="3" borderRadius="xs" bg={entry.color} flexShrink={0} />
            <LegendEntryText entry={entry} color={active ? 'fg' : 'fg.muted'} />
          </chakra.button>
        );
      })}
      {fillLabel !== undefined && (
        <HStack gap="xs">
          <FillLegendSwatch shape={shape} fillOrigin={fillOrigin} />
          <Text fontSize="xs" color="fg.muted">
            {fillLabel}
          </Text>
        </HStack>
      )}
    </HStack>
  );
}
