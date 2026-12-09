import type { ElementLazy } from '@noemata/frames/shared/blocks/nodes/blocks/lazy/lazy_element.ts';
import type { BlockLazyInput } from '@noemata/frames-schema/blocks/nodes/blocks/lazy/lazy_schema.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useState } from '../../../runtime/hooks/use_state.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { ViewportRenderingContext } from '../../../runtime/viewport_rendering.ts';

/**
 * Reducer for `@block/lazy`.
 *
 * Holds the visibility latch and emits the placeholder until the component
 * reports the block on screen, the child from then on. The child stays
 * unreduced until then, so nothing below it compiles an expression or issues a
 * query offscreen.
 *
 * Deferral is opt-in per render host (see {@link ViewportRenderingContext}).
 * Without a viewport nothing would ever trip the observer, so the latch is
 * bypassed rather than capturing a tree of placeholders.
 */
export default createBlockToElementReducer<BlockLazyInput, ElementLazy>((props) => {
  const viewportDriven = useAsyncValue(useOptionalContext(ViewportRenderingContext)) ?? false;
  const [scrolledIntoView, setVisible] = useState(false);
  const child = useWithBlock(props);

  const visible = !viewportDriven || scrolledIntoView;

  return {
    '@element/lazy': {
      visible,
      setVisible,
      children: visible ? child : (props.placeholder ?? null),
    },
  };
});
