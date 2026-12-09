import type { HierarchyRectangularNode } from 'd3-hierarchy';
import type { HierarchyNode } from '@noemata/frames/shared/blocks/nodes/blocks/hierarchy/hierarchy_node.ts';
import type { ResolvedHierarchyColorScale } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';
import type { ColorMode } from '../../../ui/color_mode/color_mode_constants.ts';
import { CONTINUOUS_DEFAULT_SCHEME, makeColorScaleApply } from '../plot/apply_color_scale.ts';
import { contrastText } from '../util/contrast_text.ts';
import type { LegendEntry } from '../util/legend_strip.tsx';
import { withoutSharedLabelPrefix } from '../util/shared_label_prefix.ts';
import { shadeColor } from '../util/shade_color.ts';

/**
 * How far a group's deepest/last node is lightened from its base hue. Nodes
 * sharing a top-level group are shaded across `[0, GROUP_SHADE_RANGE]` by their
 * depth-first order, so siblings (treemap leaves) and rings (sunburst) read as
 * slightly distinct tints of the same group color rather than one flat fill.
 */
const GROUP_SHADE_RANGE = 0.32;

const MUTED_FILL = 'var(--chakra-colors-bg-muted)';
const MUTED_FG = 'var(--chakra-colors-fg)';

interface CellColor {
  fill: string;
  /** Foreground color for text drawn over `fill`. */
  fg: string;
}

export interface ColorContext {
  resolve: (node: HierarchyRectangularNode<HierarchyNode>) => CellColor;
  /** Ordered top-level group names + their fills, for a legend. */
  legend: LegendEntry[];
}

/**
 * Build a color resolver from a Plot color scale, shared by every hierarchy
 * renderer (treemap rects, sunburst/pie/donut arcs). When the author supplied
 * a `color` column, the leaf's `colorValue` feeds the scale; otherwise every
 * node is colored by its **top-level group** (its depth-1 ancestor), so a
 * sunburst's inner rings and a treemap's leaves under the same branch share a
 * hue.
 *
 * `shadeGroups` additionally tints each node by its depth-first order within
 * its group, so concentric sunburst rings read as distinct shades of the group
 * hue. Treemaps leave it off — their leaves stay a flat per-group color.
 */
export function buildColorContext(
  root: HierarchyRectangularNode<HierarchyNode>,
  hasColorColumn: boolean,
  override: ResolvedHierarchyColorScale | undefined,
  { shadeGroups = false, colorMode }: { shadeGroups?: boolean; colorMode: ColorMode },
): ColorContext {
  const { apply, keyOf, shadeOf, legend } = hasColorColumn
    ? colorByColumn(root, override, colorMode)
    : colorByGroup(root, override, shadeGroups, colorMode);

  return {
    resolve: (node) => {
      const key = keyOf(node);
      if (key === null || key === undefined) {
        return { fill: MUTED_FILL, fg: MUTED_FG };
      }
      const base = apply(key);
      if (!base || base === 'transparent') {
        return { fill: MUTED_FILL, fg: MUTED_FG };
      }
      const fill = shadeOf ? shadeColor(base, shadeOf(node)) : base;
      return { fill, fg: contrastText(fill) ?? MUTED_FG };
    },
    legend,
  };
}

interface Resolver {
  apply: (value: unknown) => string;
  keyOf: (node: HierarchyRectangularNode<HierarchyNode>) => unknown;
  /**
   * Per-node lightness shift (passed to {@link shadeColor}) so nodes under one
   * group hue read as distinct tints. Absent when colors come from a column.
   */
  shadeOf?: (node: HierarchyRectangularNode<HierarchyNode>) => number;
  legend: LegendEntry[];
}

function colorByColumn(
  root: HierarchyRectangularNode<HierarchyNode>,
  override: ResolvedHierarchyColorScale | undefined,
  colorMode: ColorMode,
): Resolver {
  let allNumeric = true;
  let min = Infinity;
  let max = -Infinity;
  const seen = new Set<unknown>();

  for (const leaf of root.leaves()) {
    const raw = leaf.data.colorValue;
    if (raw === null || raw === undefined) {
      continue;
    }
    seen.add(raw);
    const num = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(num)) {
      allNumeric = false;
    } else {
      if (num < min) min = num;
      if (num > max) max = num;
    }
  }

  const type = override?.type ?? (allNumeric ? 'linear' : 'categorical');
  const continuous = type !== 'categorical' && type !== 'ordinal' && type !== 'band';
  const domain = override?.domain ?? (continuous ? [min, max] : ([...seen] as (number | string)[]));

  const apply = makeApply(
    { type, domain, ...(continuous && { scheme: CONTINUOUS_DEFAULT_SCHEME }) },
    override,
    colorMode,
  );
  return { apply, keyOf: (node) => node.data.colorValue, legend: [] };
}

function colorByGroup(
  root: HierarchyRectangularNode<HierarchyNode>,
  override: ResolvedHierarchyColorScale | undefined,
  shadeGroups: boolean,
  colorMode: ColorMode,
): Resolver {
  // Map every node to its top-level group once (one DFS per top branch), so the
  // per-node resolve() in the render path is an O(1) lookup rather than an
  // O(depth) ancestors() walk — this is the treemap's hot path (one resolve per
  // visible cell, re-run on focus/resize).
  const topByNodeId = new Map<string, string>();
  // Lightness shift per node: 0 for a group's representative (its depth-1 root,
  // which the legend swatch matches), ramping to GROUP_SHADE_RANGE across the
  // group's depth-first order so deeper rings get distinct tints. Only built
  // when `shadeGroups` is set (sunburst); treemaps stay a flat per-group color.
  const shadeByNodeId = shadeGroups ? new Map<string, number>() : undefined;
  const topGroups = root.children ?? [];
  for (const top of topGroups) {
    const nodes = top.descendants();
    const span = Math.max(1, nodes.length - 1);
    nodes.forEach((node, index) => {
      topByNodeId.set(node.data.id, top.data.name);
      shadeByNodeId?.set(node.data.id, (index / span) * GROUP_SHADE_RANGE);
    });
  }

  const domain = override?.domain ?? [...new Set(topGroups.map((child) => child.data.name))];
  const type = override?.type ?? 'categorical';
  const apply = makeApply({ type, domain }, override, colorMode);
  const labels = domain.map(String);
  const texts = withoutSharedLabelPrefix(labels);
  const legend = labels.map((label, index) => ({
    label,
    text: texts[index]!,
    color: apply(domain[index]),
  }));
  return {
    apply,
    keyOf: (node) => topByNodeId.get(node.data.id) ?? node.data.name,
    shadeOf: shadeByNodeId ? (node) => shadeByNodeId.get(node.data.id) ?? 0 : undefined,
    legend,
  };
}

/** {@link makeColorScaleApply} with the hierarchy's miss policy: muted fill. */
function makeApply(
  defaults: Record<string, unknown>,
  override: ResolvedHierarchyColorScale | undefined,
  colorMode: ColorMode,
): (value: unknown) => string {
  const apply = makeColorScaleApply(defaults, override, colorMode);
  return (value) => apply(value) ?? MUTED_FILL;
}
