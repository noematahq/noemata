import type {
  AlignItems,
  BackgroundColor,
  Height,
  HorizontalSpacing,
  JustifyContent,
  Spacing,
  TextColor,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementStack } from '@noemata/frames/shared/blocks/nodes/blocks/stack/stack_element.ts';
import type { BlockStackInput } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { extractWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { blockTrackCount } from '../block_tracks.ts';

/** Reducer for `@block/stack`. Resolves its expressible layout props and produces `@element/stack`. */
export default createBlockToElementReducer<BlockStackInput, ElementStack>((input) => {
  const {
    direction = 'column',
    gap,
    items,
    align_items: alignItems,
    justify_content: justifyContent,
    width,
    height,
    padding,
    divider,
    color,
    background_color: backgroundColor,
  } = input;

  const [
    resolvedGap,
    resolvedPadding,
    resolvedWidth,
    resolvedHeight,
    resolvedAlignItems,
    resolvedJustifyContent,
    resolvedDivider,
    resolvedColor,
    resolvedBackgroundColor,
  ] = useAsyncValue([
    useExpressionValue<HorizontalSpacing>(gap),
    useExpressionValue<Spacing>(padding),
    useExpressionValue<Width>(width),
    useExpressionValue<Height>(height),
    useExpressionValue<AlignItems>(alignItems),
    useExpressionValue<JustifyContent>(justifyContent),
    useExpressionValue<boolean>(divider),
    useExpressionValue<TextColor>(color),
    useExpressionValue<BackgroundColor>(backgroundColor),
  ]);

  if (direction === 'column' && resolvedGap === '2xs') {
    throw new Error('@block/stack: gap "2xs" (2px) is only accepted when direction is "row".');
  }

  const tracked =
    direction === 'column' &&
    items.some((item) => blockTrackCount(extractWithBlock(item)?.type) > 1);

  return {
    '@element/stack': {
      direction,
      ...(resolvedGap !== undefined && { gap: resolvedGap }),
      ...(resolvedPadding !== undefined && { padding: resolvedPadding }),
      ...(resolvedWidth !== undefined && { width: resolvedWidth }),
      ...(resolvedHeight !== undefined && { height: resolvedHeight }),
      ...(resolvedDivider === true && { divider: true }),
      ...(resolvedColor !== undefined && { color: resolvedColor }),
      ...(resolvedBackgroundColor !== undefined && { backgroundColor: resolvedBackgroundColor }),
      ...(tracked && { tracked: true as const }),
      children: items,
      alignItems: resolvedAlignItems,
      justifyContent: resolvedJustifyContent,
    },
  };
});
