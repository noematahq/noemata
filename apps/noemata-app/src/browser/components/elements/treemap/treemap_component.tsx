import { Box, Flex, HStack, Text } from '@chakra-ui/react';
import { useCallback, useMemo, useState } from 'react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementTreemap } from '@noemata/frames/shared/blocks/nodes/blocks/treemap/treemap_element.ts';
import type { Format } from '@noemata/format/format.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import { BODY_SIZING } from '../util/body_sizing.ts';
import { useDimensions } from '../util/use_dimensions.ts';
import { useColorMode } from '../../../ui/color_mode/use_color_mode.ts';
import { buildColorContext } from '../hierarchy/color_context.ts';
import { HierarchyTooltip } from '../hierarchy/hierarchy_tooltip.tsx';
import { formatColorValue } from '../hierarchy/format_color_value.ts';
import {
  collectCells,
  findNodeById,
  headerHeight,
  isVisibleAt,
  layoutTreemap,
  type TreemapNode,
} from './treemap_layout.ts';
import { truncateForWidth } from './treemap_text.ts';

// Inter-cell spacing is painted at render time via a non-scaling stroke
// so the gap stays at 1px in viewport pixels at every zoom level.
const CELL_GAP_PX = 1;
const MIN_LABEL_WIDTH = 40;
const MIN_LABEL_HEIGHT = 18;
const MIN_VALUE_HEIGHT = 32;
const LABEL_FONT_SIZE = 11;
const VALUE_FONT_SIZE = 10;
const HEADER_FONT_SIZE = 10;
const LABEL_FONT_WEIGHT = 500;
const VALUE_FONT_WEIGHT = 400;
const TEXT_PADDING_X = 5;
const TEXT_PADDING_Y = 4;
const TRANSITION_MS = 450;

const DEFAULT_VALUE_FORMAT: Format = { number: { compact: true, decimals: 2 } };
const HEADER_FG = 'var(--chakra-colors-fg-muted)';
const HEADER_NEUTRAL_FILL = 'var(--chakra-colors-bg-muted)';

/**
 * How much of the group's hue its header band keeps. Enough that the band
 * reads as the top of the group's block rather than as a gap between blocks,
 * faint enough that the leaves stay the thing you see. Mixed toward
 * `transparent` (not a token) so it lands the same in either color mode.
 */
const HEADER_TINT = '22%';

const EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
const TRANSFORM_TRANSITION = `transform ${TRANSITION_MS}ms ${EASE}`;
const OPACITY_TRANSITION = `opacity ${TRANSITION_MS}ms ${EASE}`;
const FULL_TRANSITION = `${TRANSFORM_TRANSITION}, ${OPACITY_TRANSITION}`;

interface Viewport {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

interface TooltipPos {
  x: number;
  y: number;
}

/**
 * Everything the render layers need that doesn't depend on hover state.
 * Computed once per layout/focus change so a pointer move doesn't
 * re-parse colors or re-measure text for every cell.
 */
interface RenderableCell {
  node: TreemapNode;
  /** Layout-space width / height in viewport pixels (input to the wrapper transform). */
  width: number;
  height: number;
  /** Post-transform position in viewport pixels (for the text layer). */
  tx: number;
  ty: number;
  /** Post-transform size (for label-fit decisions and the text clip). */
  renderedW: number;
  renderedH: number;
  /** A group: it paints only its header band, its children cover the rest. */
  isGroup: boolean;
  /** Layout-space height of that band. Zero where the layout suppressed it. */
  bandHeight: number;
  /** Post-transform height of the box the label is drawn in and clipped to. */
  labelBoxH: number;
  visible: boolean;
  fill: string;
  fg: string;
  labelText: string;
  valueText: string;
}

export const TreemapComponent: ComponentElement<ElementTreemap> = (props) => {
  const { root, colorScale, hasColorColumn, valueFormat, colorFormat, onLeafClick, children } =
    props;

  const { colorMode } = useColorMode();
  const { ref, width: vpW, height: vpH } = useDimensions<HTMLDivElement>();
  const formatValue = useMemo(
    () => getFormatter(valueFormat ?? DEFAULT_VALUE_FORMAT),
    [valueFormat],
  );
  const formatColor = useMemo(
    () => (colorFormat ? getFormatter(colorFormat) : null),
    [colorFormat],
  );

  const [focusId, setFocusId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tooltipPos, setTooltipPos] = useState<TooltipPos | null>(null);

  /**
   * Layout sized to the actual viewport — root focus maps 1:1, so the header
   * band and the text-fit thresholds are interpreted directly in screen
   * pixels. Cells reconcile by `data.id` across re-layouts so transitions
   * glide on resize and data refreshes.
   */
  const layout = useMemo(() => {
    if (!root.children?.length || vpW <= 0 || vpH <= 0) {
      return null;
    }
    return layoutTreemap(root, { width: vpW, height: vpH });
  }, [root, vpW, vpH]);

  const focus = useMemo(() => {
    if (!layout) {
      return null;
    }
    return focusId === null ? layout : (findNodeById(layout, focusId) ?? layout);
  }, [layout, focusId]);

  /**
   * Zooms the focus's *content* box — its rect minus its own header band —
   * to fill the viewport. Zooming the full rect instead would magnify that
   * band by the same factor, leaving a dead strip across the top that grows
   * with every level you drill into.
   */
  const viewport = useMemo<Viewport | null>(() => {
    if (!focus) {
      return null;
    }
    const top = focus.y0 + headerHeight(focus);
    const fw = Math.max(1, focus.x1 - focus.x0);
    const fh = Math.max(1, focus.y1 - top);
    const scaleX = vpW / fw;
    const scaleY = vpH / fh;
    return { scaleX, scaleY, offsetX: -focus.x0 * scaleX, offsetY: -top * scaleY };
  }, [focus, vpW, vpH]);

  const colorContext = useMemo(
    () => (layout ? buildColorContext(layout, hasColorColumn, colorScale, { colorMode }) : null),
    [layout, hasColorColumn, colorScale, colorMode],
  );

  const rawCells = useMemo(() => (focus ? collectCells(focus) : []), [focus]);
  const breadcrumbs = useMemo(() => (focus ? focus.ancestors().reverse() : []), [focus]);
  const focusValue = focus?.value ?? 0;

  /**
   * Pre-compute every cell's render-time data. This is the expensive
   * step (RGB parse + luminance + canvas `measureText` × binary search),
   * so we cache it here and have the rect/text layers consume the list
   * directly. Hover, click, and tooltip moves no longer re-run any of it.
   */
  const cells = useMemo<RenderableCell[]>(() => {
    if (!focus || !viewport || !colorContext) {
      return [];
    }
    return rawCells.map((node) => {
      const width = Math.max(0.01, node.x1 - node.x0);
      const height = Math.max(0.01, node.y1 - node.y0);
      const renderedW = width * viewport.scaleX;
      const renderedH = height * viewport.scaleY;
      const tx = node.x0 * viewport.scaleX + viewport.offsetX;
      const ty = node.y0 * viewport.scaleY + viewport.offsetY;
      const isGroup = hasChildren(node);
      const visible = isVisibleAt(node, focus);
      const color = colorContext.resolve(node);
      const fill = isGroup ? headerFill(color.fill, hasColorColumn) : color.fill;
      const fg = isGroup ? HEADER_FG : color.fg;

      // A group's label lives in the band its children leave free. Where the
      // layout suppressed the band the group is a pure container: no band to
      // paint or write in, and nothing to overpaint its children with.
      const bandHeight = isGroup ? headerHeight(node) : 0;
      const labelBoxH = isGroup ? bandHeight * viewport.scaleY : renderedH;
      const fits = renderedW > MIN_LABEL_WIDTH && labelBoxH > MIN_LABEL_HEIGHT;
      const fontSize = isGroup ? HEADER_FONT_SIZE : LABEL_FONT_SIZE;
      const budget = Math.max(0, renderedW - TEXT_PADDING_X * 2);
      const labelText = fits
        ? truncateForWidth(node.data.name, budget, fontSize, LABEL_FONT_WEIGHT)
        : '';

      let valueText = '';
      if (labelText && !isGroup && renderedH > MIN_VALUE_HEIGHT) {
        const value = node.value ?? 0;
        const base = formatValue(value);
        const line =
          focusValue > 0 ? `${base} · ${((value / focusValue) * 100).toFixed(1)}%` : base;
        valueText = truncateForWidth(line, budget, VALUE_FONT_SIZE, VALUE_FONT_WEIGHT);
      }

      return {
        node,
        width,
        height,
        tx,
        ty,
        renderedW,
        renderedH,
        isGroup,
        bandHeight,
        labelBoxH,
        visible,
        fill,
        fg,
        labelText,
        valueText,
      };
    });
  }, [rawCells, focus, viewport, colorContext, hasColorColumn, focusValue, formatValue]);

  const handleCellClick = useCallback(
    (node: TreemapNode) => {
      if (hasChildren(node)) {
        setFocusId(node.data.id);
        return;
      }
      if (node.parent && node.parent !== focus) {
        setFocusId(node.parent.data.id);
        return;
      }
      onLeafClick?.(node.data);
    },
    [focus, onLeafClick],
  );

  const handleCellEnter = useCallback((id: string) => setHoveredId(id), []);
  const handleCellLeave = useCallback(() => setHoveredId(null), []);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    setTooltipPos({ x: e.clientX, y: e.clientY });
  }, []);

  const handleContainerLeave = useCallback(() => {
    setHoveredId(null);
    setTooltipPos(null);
  }, []);

  if (children?.empty) {
    return (
      <Flex direction="column" w="100%" h="100%">
        <Box {...BODY_SIZING.treemap}>{children.empty}</Box>
      </Flex>
    );
  }

  const hovered = hoveredId && layout ? findNodeById(layout, hoveredId) : null;

  return (
    <Flex direction="column" w="100%" h="100%">
      <Breadcrumbs nodes={breadcrumbs} onSelect={setFocusId} />
      <Box
        ref={ref}
        {...BODY_SIZING.treemap}
        position="relative"
        overflow="hidden"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleContainerLeave}
      >
        {viewport && cells.length > 0 && (
          // Absolutely positioned so the box this SVG is measured against is
          // never sized by the SVG itself — the measurement stays a pure
          // read of what the container granted.
          <svg
            width={vpW}
            height={vpH}
            style={{ display: 'block', position: 'absolute', top: 0, left: 0 }}
          >
            <RectLayer
              cells={cells}
              viewport={viewport}
              hoveredId={hoveredId}
              onCellEnter={handleCellEnter}
              onCellLeave={handleCellLeave}
              onCellClick={handleCellClick}
            />
            <TextLayer cells={cells} />
          </svg>
        )}
        {hovered && tooltipPos && (
          <HierarchyTooltip
            clientX={tooltipPos.x}
            clientY={tooltipPos.y}
            name={hovered.data.name}
            path={ancestorNames(hovered)}
            value={formatValue(hovered.value ?? 0)}
            percent={focusValue > 0 ? ((hovered.value ?? 0) / focusValue) * 100 : null}
            color={colorContext?.resolve(hovered).fill ?? 'var(--chakra-colors-bg-muted)'}
            detail={formatColorValue(hovered.data.colorValue, formatColor)}
          />
        )}
      </Box>
    </Flex>
  );
};

interface BreadcrumbsProps {
  nodes: TreemapNode[];
  onSelect: (id: string | null) => void;
}

function Breadcrumbs({ nodes, onSelect }: BreadcrumbsProps) {
  return (
    <HStack px="sm" py="xs" fontSize="xs" color="fg.muted" minH="24px" gap="xs">
      {nodes.map((node, idx) => {
        const isLast = idx === nodes.length - 1;
        const label = idx === 0 ? 'All' : node.data.name;
        return (
          <HStack key={node.data.id} gap="xs">
            {isLast ? (
              <Text color="fg">{label}</Text>
            ) : (
              <Text
                cursor="pointer"
                textDecoration="underline"
                textUnderlineOffset="2px"
                _hover={{ color: 'fg' }}
                onClick={() => onSelect(idx === 0 ? null : node.data.id)}
              >
                {label}
              </Text>
            )}
            {!isLast && <Text color="fg.muted">/</Text>}
          </HStack>
        );
      })}
    </HStack>
  );
}

interface RectLayerProps {
  cells: RenderableCell[];
  viewport: Viewport;
  hoveredId: string | null;
  onCellEnter: (id: string) => void;
  onCellLeave: () => void;
  onCellClick: (node: TreemapNode) => void;
}

/**
 * Rect layer. The outer `<g>` zooms the focused virtual rect to fill
 * the viewport; inside, each cell is a unit `<rect>` inside a per-cell
 * `<g style="transform: translate scale">`. The wrapper transitions
 * animate focus changes; the per-cell transitions animate data refreshes.
 *
 * A group paints only the top slice its children leave free — its header
 * band, in a tint of the group's own color — so the group reads as one
 * block with a title rather than as blocks separated by blank strips.
 */
function RectLayer({
  cells,
  viewport,
  hoveredId,
  onCellEnter,
  onCellLeave,
  onCellClick,
}: RectLayerProps) {
  return (
    <g
      style={{
        transform: `translate(${viewport.offsetX}px, ${viewport.offsetY}px) scale(${viewport.scaleX}, ${viewport.scaleY})`,
        transformOrigin: '0 0',
        transition: TRANSFORM_TRANSITION,
      }}
    >
      {cells.map((cell) => {
        // Unit-square coordinates: a leaf fills its cell, a group covers only
        // the band above its children.
        const fraction = cell.isGroup ? cell.bandHeight / cell.height : 1;
        if (fraction <= 0) {
          return null;
        }
        const id = cell.node.data.id;
        return (
          <g
            key={id}
            style={{
              transform: `translate(${cell.node.x0}px, ${cell.node.y0}px) scale(${cell.width}, ${cell.height})`,
              transformOrigin: '0 0',
              transition: TRANSFORM_TRANSITION,
            }}
          >
            <rect
              x={0}
              y={0}
              width={1}
              height={fraction}
              fill={cell.fill}
              stroke="var(--chakra-colors-bg)"
              strokeWidth={CELL_GAP_PX}
              vectorEffect="non-scaling-stroke"
              style={{
                opacity: cell.visible ? (hoveredId === id ? 1 : 0.92) : 0,
                transition: OPACITY_TRANSITION,
                cursor: 'pointer',
                pointerEvents: cell.visible ? 'auto' : 'none',
              }}
              onMouseEnter={() => onCellEnter(id)}
              onMouseLeave={onCellLeave}
              onClick={() => onCellClick(cell.node)}
            />
          </g>
        );
      })}
    </g>
  );
}

interface TextLayerProps {
  cells: RenderableCell[];
}

/**
 * Text layer. Sits outside the zoom transform so labels never warp;
 * each label is wrapped in a nested `<svg overflow="hidden">` that
 * hard-clips any residual subpixel overflow.
 */
function TextLayer({ cells }: TextLayerProps) {
  return (
    <g pointerEvents="none">
      {cells.map((cell) => {
        if (!cell.labelText) {
          return null;
        }
        const fontSize = cell.isGroup ? HEADER_FONT_SIZE : LABEL_FONT_SIZE;
        return (
          <g
            key={cell.node.data.id}
            style={{
              transform: `translate(${cell.tx}px, ${cell.ty}px)`,
              transition: FULL_TRANSITION,
              opacity: cell.visible ? 1 : 0,
            }}
          >
            <svg
              width={Math.max(0, cell.renderedW)}
              height={Math.max(0, cell.labelBoxH)}
              overflow="hidden"
            >
              <text
                x={TEXT_PADDING_X}
                y={TEXT_PADDING_Y + fontSize}
                fontSize={fontSize}
                fontWeight={LABEL_FONT_WEIGHT}
                fill={cell.fg}
              >
                {cell.labelText}
              </text>
              {cell.valueText && (
                <text
                  x={TEXT_PADDING_X}
                  y={TEXT_PADDING_Y + LABEL_FONT_SIZE + VALUE_FONT_SIZE + 4}
                  fontSize={VALUE_FONT_SIZE}
                  fontWeight={VALUE_FONT_WEIGHT}
                  fill={cell.fg}
                  opacity={0.85}
                >
                  {cell.valueText}
                </text>
              )}
            </svg>
          </g>
        );
      })}
    </g>
  );
}

function hasChildren(node: TreemapNode): boolean {
  return (node.children?.length ?? 0) > 0;
}

/**
 * Fill for a group's header band: a tint of the group's own color. Under an
 * explicit `color` column there is no such color — the scale reads a leaf's
 * `colorValue`, which a group doesn't have — so the band falls back to the
 * neutral surface rather than to a tint of the resolver's miss color.
 */
function headerFill(groupFill: string, hasColorColumn: boolean): string {
  if (hasColorColumn) {
    return HEADER_NEUTRAL_FILL;
  }
  return `color-mix(in srgb, ${groupFill} ${HEADER_TINT}, transparent)`;
}

/**
 * Group names on the way down to `node`, outermost first — the levels of the
 * hierarchy above the hovered cell, which its own name alone doesn't say.
 * Excludes the synthetic root and `node` itself.
 */
function ancestorNames(node: TreemapNode): string[] {
  return node
    .ancestors()
    .reverse()
    .slice(1, -1)
    .map((ancestor) => ancestor.data.name);
}
