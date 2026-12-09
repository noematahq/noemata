import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementTooltip } from '@noemata/frames/shared/blocks/nodes/blocks/tooltip/tooltip_element.ts';
import type { BlockTooltipProps } from '@noemata/frames-schema/blocks/nodes/blocks/tooltip/tooltip_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';

/**
 * Reducer for `@block/tooltip`. Resolves `content` and passes the child block
 * through; without a child, the element renders an info icon as the trigger.
 */
export default createBlockToElementReducer<BlockTooltipProps, ElementTooltip>((props) => {
  const child = useWithBlock(props);
  const [content, size] = useAsyncValue([
    useExpressionValue<string>(props.content),
    useExpressionValue<Size>(props.size),
  ]);

  return {
    '@element/tooltip': {
      ...(content !== undefined && content !== '' && { content }),
      size: size ?? 'md',
      ...(child !== null && { children: child }),
    },
  };
});
