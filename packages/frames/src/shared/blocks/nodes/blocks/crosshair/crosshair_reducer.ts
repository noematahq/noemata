import type { BrushOptions } from '@noemata/frames-schema/blocks/nodes/blocks/plot/plot_scale.ts';
import {
  CROSSHAIR_CONTEXT_KEY,
  DEFAULT_CROSSHAIR_TOP_N,
} from '@noemata/frames-schema/blocks/nodes/blocks/crosshair/crosshair_schema.ts';
import type {
  ElementCrosshair,
  ResolvedCrosshairSettings,
} from '@noemata/frames/shared/blocks/nodes/blocks/crosshair/crosshair_element.ts';
import type { BlockCrosshairProps } from '@noemata/frames-schema/blocks/nodes/blocks/crosshair/crosshair_schema.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useTimerangeWriter } from '../../hooks/use_timerange.ts';
import type { ValueRange } from '../../../runtime/range_filter.ts';

/**
 * Reducer for `@block/crosshair`.
 *
 * Resolves authoring settings (with defaults) and builds `commitBrush` — the
 * dispatcher that turns a brushed {@link ValueRange} into a side effect per the
 * axis's {@link BrushOptions}. Today it handles only `timerange` (write the
 * global window); new scope-level variants add a `case` here and resolve their
 * binding alongside the timerange one. It reads each binding's *subject* without
 * subscribing to its value — the crosshair must not re-cycle (and tear down
 * its React cursor state) on every change; the write side is all a brush needs.
 */
export default createBlockToElementReducer<BlockCrosshairProps, ElementCrosshair>((props) => {
  const children = useWithBlock(props);

  const writeTimerange = useTimerangeWriter();

  const commitBrush = useMemo(() => {
    // No target resolvable → no commit (brushing disabled). As more scope-level
    // variants land, widen this guard to "any supported target is present".
    if (!writeTimerange) {
      return undefined;
    }
    return (options: BrushOptions, range: ValueRange) => {
      // A window needs both edges and real width — a band axis can hand us an
      // open-ended or single-value range, which is a selection but not a window.
      if ('timerange' in options && range.end !== null && range.end > range.start) {
        writeTimerange({ start: range.start, end: range.end });
      }
    };
  }, [writeTimerange]);

  const settings: ResolvedCrosshairSettings = {
    enabled: props.enabled ?? true,
    topN: props.top_n ?? DEFAULT_CROSSHAIR_TOP_N,
    brush: props.brush ?? true,
  };

  return {
    '@element/crosshair': {
      settings,
      ...(commitBrush ? { commitBrush } : {}),
      // Provide the settings to descendants via `@block/context` (so engine-side
      // consumers — e.g. a block-based tooltip — can read the scope's config),
      // and render the wrapped block inside it. The `@element/crosshair` React
      // provider wraps the whole, carrying the cursor + `commitBrush`.
      children: {
        '@block/context': {
          extend: { [CROSSHAIR_CONTEXT_KEY]: { '@expr/literal': settings } },
          block: children!,
        },
      },
    },
  };
});
