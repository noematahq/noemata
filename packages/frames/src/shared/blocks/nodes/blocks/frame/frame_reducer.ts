import type { BlockFrameInput } from '@noemata/frames-schema/blocks/nodes/blocks/frame/frame_schema.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { createBlockToBlockReducer } from '../../../util/reducer_helpers.ts';
import { useColorScaleContextEntries } from '../color_scale/use_color_scale_context_entries.ts';
import { useFilterContextEntries } from '../filter_context/use_filter_context_entries.ts';
import {
  frameContextEntries,
  useFrameTemplateRegistry,
  useFrameTimerangeEntries,
  useResolvedFrame,
} from './use_resolved_frame.ts';

/** Resolves a frame and renders its child with that frame's contexts. */
export default createBlockToBlockReducer<BlockFrameInput>((input) => {
  const child = useWithBlock(input);
  const resolved = useResolvedFrame(input);
  const templateRegistry = useFrameTemplateRegistry(resolved);
  const filterEntries = useFilterContextEntries(true, { inherit: false });
  const colorScaleEntries = useColorScaleContextEntries(true);
  const timerangeEntries = useFrameTimerangeEntries(resolved);

  return useMemo(() => {
    // `@block/frame` always carries a reference, so resolution is non-null once
    // it settles; the guard only satisfies the optional return type.
    if (!resolved || templateRegistry === null) {
      return null;
    }
    if (child === null) {
      // The schema requires a child, but a markdown ```block cell is not
      // schema-validated — so say what is wrong rather than render nothing.
      throw new Error(
        '@block/frame: a `block` child is required — it is what renders against the referenced frame.',
      );
    }
    return {
      '@block/context': {
        extend: {
          ...frameContextEntries(resolved, templateRegistry),
          ...filterEntries,
          ...colorScaleEntries,
          ...timerangeEntries,
        },
        block: child,
      },
    };
  }, [resolved, templateRegistry, filterEntries, colorScaleEntries, timerangeEntries, child]);
});
