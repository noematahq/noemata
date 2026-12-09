import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import type { Spacing } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockContext } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_schema.ts';
import type { BlockCrosshair } from '@noemata/frames-schema/blocks/nodes/blocks/crosshair/crosshair_schema.ts';
import type { ElementPage } from '@noemata/frames/shared/blocks/nodes/blocks/page/page_element.ts';
import type { BlockPageInput } from '@noemata/frames-schema/blocks/nodes/blocks/page/page_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { TIMERANGE_CONTEXT_KEY } from '../../../runtime/timerange_context.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';

/**
 * Reducer for `@block/page`.
 *
 * Resolves `padding` (defaulting to `lg`) and the optional `title`, then
 * produces `@element/page` with the body as its single child. The body is
 * auto-wrapped in a default `@block/crosshair` so every page is a
 * dashboard-scoped crosshair/brush group with no authoring; a nested
 * crosshair deeper in the tree shadows this default for its subtree (it
 * composes via context, so no de-dup is needed).
 *
 * The page does not own a window: the enclosing `@block/frame` seeds
 * `_timerange` from its route's `settings.default_timerange` (see
 * `useFrameTimerangeEntries`), and the page inherits it. Only an explicit
 * `timerange` prop re-seeds the slot, wrapping the crosshair in a
 * `@block/context` so both the crosshair (its brush target) and the body
 * resolve that window instead.
 *
 * The title is included only when it resolves to a non-empty string; rendering
 * (padding, `bg.muted` background, full-height fill, title placement) is handled
 * by `PageComponent`.
 */
export default createBlockToElementReducer<BlockPageInput, ElementPage>((props) => {
  const body = useWithBlock(props);
  const { timerange } = props;

  const children = useMemo<Block | null>(() => {
    const wrapped = body as Block | null;
    // A page with no body resolves to null; pass it through (rendered empty).
    // Always wrap otherwise — no need to detect an existing crosshair:
    // `@block/crosshair` composes via context shadowing, so a nested
    // user-authored one simply overrides this default for its subtree.
    if (!wrapped) {
      return null;
    }
    const withCrosshair = { '@block/crosshair': { block: wrapped } } satisfies BlockCrosshair;

    if (!timerange) {
      return withCrosshair;
    }
    return {
      '@block/context': {
        extend: { [TIMERANGE_CONTEXT_KEY]: asExpression(timerange) },
        block: withCrosshair,
      },
    } satisfies BlockContext;
  }, [body, timerange]);

  const [padding, title] = useAsyncValue([
    useExpressionValue<Spacing>(props.padding),
    useExpressionValue<string>(props.title),
  ]);

  return {
    '@element/page': {
      padding: padding ?? 'lg',
      ...(typeof title === 'string' && title.length > 0 && { title }),
      children: children!,
    },
  };
});
