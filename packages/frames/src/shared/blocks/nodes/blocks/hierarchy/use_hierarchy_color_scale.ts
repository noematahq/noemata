import { map, type Observable } from 'rxjs';
import {
  isChartPaletteRef,
  resolveChartPaletteRange,
} from '@noemata/frames-schema/blocks/nodes/blocks/plot/chart_palettes.ts';
import { normalizeColorScaleType } from '@noemata/frames-schema/blocks/nodes/blocks/color_scale/color_scale_options.ts';
import type {
  HierarchyColorScale,
  ResolvedHierarchyColorScale,
} from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';
import type { HierarchyScales } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_scales.ts';
import { useSharedColorRange } from '../../../runtime/use_shared_color_range.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { hierarchyColorValues } from './hierarchy_color_values.ts';
import type { HierarchyNode } from './hierarchy_node.ts';

/**
 * Lower the two authored forms the renderer can't read: a `range: { palette }`
 * becomes the concrete theme colours it names, matched to the authored `domain`
 * by entry name (and implying the palette's own entry order when no domain is
 * authored), and a binning `type` splits into a bare family plus its bucket
 * count. The hierarchy counterpart of what `mapColorScale` does for a plot.
 */
function resolveAuthored(
  authored: HierarchyColorScale | undefined,
  domain: (string | number)[] | undefined,
): ResolvedHierarchyColorScale | undefined {
  if (!authored) {
    return undefined;
  }
  const { range, type: authoredType } = authored;
  const { type, n } = normalizeColorScaleType(authoredType);
  const resolved: ResolvedHierarchyColorScale = {
    ...authored,
    // Destructured so the guard narrows `range` to the concrete-colour arm,
    // which it cannot do through the property access alone.
    range: isChartPaletteRef(range) ? undefined : range,
    type,
    domain,
    ...(n !== undefined && { n }),
  };
  if (isChartPaletteRef(range)) {
    return { ...resolved, ...resolveChartPaletteRange(range, domain) };
  }
  return resolved;
}

/**
 * A colour channel's scale, resolved against the frame-shared assignment when
 * the author opted in with a `share` key. The chart family supplies the
 * distinct values it colours by as `values$`; the merge is family-independent
 * and shared by the hierarchy blocks and `@block/waffle`.
 *
 * Also the point where a named palette becomes concrete colours, so every
 * renderer downstream holds a {@link ResolvedHierarchyColorScale} it can hand
 * straight to `Plot.scale`. Sharing and a palette never both apply — a palette
 * is a `range`, and a pinned range opts out of sharing.
 */
export function useSharedChannelColorScale(
  authored: HierarchyColorScale | undefined,
  values$: Observable<readonly string[]>,
): ResolvedHierarchyColorScale | undefined {
  // The domain orders the palette match and the swatches, and the renderer has
  // no compiler — so resolve it before either sharing or the palette reads it.
  const [domain] = useAsyncValue([useExpressionValue<(string | number)[]>(authored?.domain)]);
  const shared = useSharedColorRange(authored && { ...authored, domain }, values$);

  return useMemo(() => {
    const resolved = resolveAuthored(authored, domain);
    if (!shared) {
      return resolved;
    }
    // A shared assignment is always a categorical mapping, so default the family
    // rather than letting an inferred `linear` reinterpret the zipped range.
    return { ...resolved, type: resolved?.type ?? 'categorical', ...shared };
  }, [authored, domain, shared]);
}

/**
 * The colour scale a hierarchy renderer receives: the authored `scales.color`,
 * resolved against the frame-shared assignment. Shared by the radial blocks
 * and `@block/treemap` — both colour by top-level group (or by a `color`
 * column), so they register and project identically.
 */
export function useHierarchyColorScale({
  scales,
  hierarchy$,
  hasColorColumn,
}: {
  scales: HierarchyScales | undefined;
  hierarchy$: Observable<HierarchyNode>;
  hasColorColumn: boolean;
}): ResolvedHierarchyColorScale | undefined {
  const colorValues$ = useMemo(
    () => hierarchy$.pipe(map((node) => hierarchyColorValues(node, hasColorColumn))),
    [hierarchy$, hasColorColumn],
  );
  return useSharedChannelColorScale(scales?.color, colorValues$);
}
