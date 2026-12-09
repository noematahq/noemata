import { Box, Flex } from '@chakra-ui/react';
import { useCallback, useMemo, useState } from 'react';
import { hierarchy, partition, type HierarchyRectangularNode } from 'd3-hierarchy';
import { arc as d3Arc } from 'd3-shape';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementArc } from '@noemata/frames/shared/blocks/nodes/blocks/arc/arc_element.ts';
import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';
import type { Format } from '@noemata/format/format.ts';
import { getFormatter } from '@noemata/format/format_utils.ts';
import { useDimensions } from '../util/use_dimensions.ts';
import { BODY_SIZING } from '../util/body_sizing.ts';
import { useColorMode } from '../../../ui/color_mode/use_color_mode.ts';
import { buildColorContext } from '../hierarchy/color_context.ts';
import { HierarchyTooltip } from '../hierarchy/hierarchy_tooltip.tsx';
import { LegendStrip } from '../util/legend_strip.tsx';
import { formatColorValue } from '../hierarchy/format_color_value.ts';

const DEFAULT_VALUE_FORMAT: Format = { number: { compact: true, decimals: 2 } };

const SLICE_STROKE = 'var(--chakra-colors-bg)';
const OPACITY_TRANSITION = 'opacity var(--chakra-durations-fast) var(--chakra-easings-ease-out)';

/** Margin between the chart's bounding box and the outer radius, in px. */
const RADIUS_MARGIN = 8;
/** Wedges narrower than this (radians, ~17°) omit their in-arc % label. */
const MIN_LABEL_ANGLE = 0.3;
const LABEL_FONT_SIZE = 11;
const DIMMED_OPACITY = 0.45;

type ArcNode = HierarchyRectangularNode<HierarchyNode>;

interface RenderableArc {
  id: string;
  name: string;
  value: number;
  colorValue: HierarchyNode['colorValue'];
  path: string;
  centroid: [number, number];
  angle: number;
  fill: string;
  fg: string;
}

interface Geometry {
  arcs: RenderableArc[];
  holeR: number;
  cx: number;
  cy: number;
}

interface TooltipPos {
  x: number;
  y: number;
}

/**
 * Radial part-of-whole renderer for `@block/arc` in every shape. Lays the
 * {@link HierarchyNode} root out with `d3.partition` — one ring per depth
 * level — and draws each node as a `d3.arc`. A single-level hierarchy
 * (`pie` / `donut`) is one ring; a `sunburst` stacks them outward.
 */
export const ArcComponent: ComponentElement<ElementArc> = (props) => {
  const { root, innerRadius, colorScale, hasColorColumn, valueFormat, colorFormat, children } =
    props;

  const { colorMode } = useColorMode();
  const { ref, width, height } = useDimensions<HTMLDivElement>();
  const [hovered, setHovered] = useState<string | null>(null);
  const [tooltipPos, setTooltipPos] = useState<TooltipPos | null>(null);

  const formatValue = useMemo(
    () => getFormatter(valueFormat ?? DEFAULT_VALUE_FORMAT),
    [valueFormat],
  );
  const formatColor = useMemo(
    () => (colorFormat ? getFormatter(colorFormat) : null),
    [colorFormat],
  );

  /** Angular layout — independent of size, so it only recomputes on data change. */
  const partitioned = useMemo<ArcNode | null>(() => {
    if (!root.children?.length) {
      return null;
    }
    const h = hierarchy<HierarchyNode>(root)
      .sum((d) => d.value)
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
    return partition<HierarchyNode>().size([2 * Math.PI, 1])(h);
  }, [root]);

  const colorContext = useMemo(
    () =>
      partitioned
        ? buildColorContext(partitioned, hasColorColumn, colorScale, {
            shadeGroups: true,
            colorMode,
          })
        : null,
    [partitioned, hasColorColumn, colorScale, colorMode],
  );

  const total = partitioned?.value ?? 0;

  const geometry = useMemo<Geometry | null>(() => {
    if (!partitioned || !colorContext || width <= 0 || height <= 0) {
      return null;
    }
    const radius = Math.max(0, Math.min(width, height) / 2 - RADIUS_MARGIN);
    const holeR = Math.min(Math.max(innerRadius, 0), 0.95) * radius;
    // Rings are sized against the full tree from the root: depth is absolute.
    // Sunburst drill-down (a deferred follow-up) would make this focus-relative
    // — divide by the focused node's height and offset depth by its depth.
    const maxDepth = partitioned.height;
    const ringThickness = maxDepth > 0 ? (radius - holeR) / maxDepth : 0;

    const generator = d3Arc<ArcNode>()
      .startAngle((d) => d.x0)
      .endAngle((d) => d.x1)
      .innerRadius((d) => holeR + (d.depth - 1) * ringThickness)
      .outerRadius((d) => holeR + d.depth * ringThickness);

    const arcs = partitioned
      .descendants()
      .filter((d) => d.depth >= 1)
      .map((d) => {
        const color = colorContext.resolve(d);
        return {
          id: d.data.id,
          name: d.data.name,
          value: d.value ?? 0,
          colorValue: d.data.colorValue,
          path: generator(d) ?? '',
          centroid: generator.centroid(d),
          angle: d.x1 - d.x0,
          fill: color.fill,
          fg: color.fg,
        };
      });

    return { arcs, holeR, cx: width / 2, cy: height / 2 };
  }, [partitioned, colorContext, width, height, innerRadius]);

  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    setTooltipPos({ x: e.clientX, y: e.clientY });
  }, []);

  const handleMouseLeave = useCallback(() => {
    setHovered(null);
    setTooltipPos(null);
  }, []);

  if (children?.empty) {
    return (
      <Flex direction="column" w="100%" height="100%">
        <Box {...BODY_SIZING.arc}>{children.empty}</Box>
      </Flex>
    );
  }

  const hoveredArc = hovered ? (geometry?.arcs.find((a) => a.id === hovered) ?? null) : null;

  return (
    <Flex direction="column" w="100%" height="100%">
      <Box
        ref={ref}
        {...BODY_SIZING.arc}
        position="relative"
        overflow="hidden"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        {geometry && (
          <svg width={width} height={height} style={{ display: 'block' }}>
            <g transform={`translate(${geometry.cx}, ${geometry.cy})`}>
              {geometry.arcs.map((a) => (
                <path
                  key={a.id}
                  d={a.path}
                  fill={a.fill}
                  stroke={SLICE_STROKE}
                  strokeWidth={1}
                  style={{
                    opacity: hovered === null || hovered === a.id ? 1 : DIMMED_OPACITY,
                    transition: OPACITY_TRANSITION,
                  }}
                  onMouseEnter={() => setHovered(a.id)}
                  onMouseLeave={() => setHovered(null)}
                />
              ))}
              <g pointerEvents="none">
                {total > 0 &&
                  geometry.arcs.map((a) =>
                    a.angle >= MIN_LABEL_ANGLE ? (
                      <text
                        key={a.id}
                        x={a.centroid[0]}
                        y={a.centroid[1]}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fontSize={LABEL_FONT_SIZE}
                        fontWeight={500}
                        fill={a.fg}
                      >
                        {Math.round((a.value / total) * 100)}%
                      </text>
                    ) : null,
                  )}
                {geometry.holeR > 0 && total > 0 && (
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={Math.max(12, Math.min(geometry.holeR / 2.4, 22))}
                    fontWeight={600}
                    fill="var(--chakra-colors-fg)"
                  >
                    {formatValue(total)}
                  </text>
                )}
              </g>
            </g>
          </svg>
        )}
        {hoveredArc && tooltipPos && (
          <HierarchyTooltip
            clientX={tooltipPos.x}
            clientY={tooltipPos.y}
            name={hoveredArc.name}
            value={formatValue(hoveredArc.value)}
            percent={total > 0 ? (hoveredArc.value / total) * 100 : null}
            color={hoveredArc.fill}
            detail={
              hasColorColumn ? formatColorValue(hoveredArc.colorValue, formatColor) : undefined
            }
          />
        )}
      </Box>
      <LegendStrip entries={colorContext?.legend ?? []} justify="center" />
    </Flex>
  );
};
