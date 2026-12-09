import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import {
  COLOR_SCALE_CONTEXT_KEY,
  createColorScaleAPI,
} from '../../../runtime/color_scale_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';

/**
 * Build the `@block/context` extend entry that opens a frame-scoped colour
 * coordinator (`_colorScale`), so charts that opt into a shared colour scale
 * (their `share` key) pool within this frame. Returns `{}` (and creates no
 * coordinator) when `enabled` is `false`, so callers that only sometimes open a
 * scope can still call the hook unconditionally.
 *
 * Unlike {@link import('../filter_context/use_filter_context_entries.ts').useFilterContextEntries},
 * this does NOT chain to a parent: colour sharing is frame-scoped by design (a
 * shared key pools charts within one frame, not across frames), so each frame
 * boundary that enables it gets a fresh coordinator.
 */
export function useColorScaleContextEntries(enabled: boolean): Record<string, Expression> {
  return useMemo(() => {
    const entries: Record<string, Expression> = {};
    if (enabled) {
      entries[COLOR_SCALE_CONTEXT_KEY] = expr('@expr/literal', createColorScaleAPI());
    }
    return entries;
  }, [enabled]);
}
