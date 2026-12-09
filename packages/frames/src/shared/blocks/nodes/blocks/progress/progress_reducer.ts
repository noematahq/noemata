import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementProgress } from '@noemata/frames/shared/blocks/nodes/blocks/progress/progress_element.ts';
import type { BlockProgressProps } from '@noemata/frames-schema/blocks/nodes/blocks/progress/progress_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';

/** Reducer for `@block/progress`. */
export default createBlockToElementReducer<BlockProgressProps, ElementProgress>((props) => {
  const [color, value, prepend, append] = useAsyncValue([
    useExpressionValue<BackgroundColor>(props.color),
    useExpressionValue<number>(props.value),
    useExpressionValue<string>(props.prepend),
    useExpressionValue<string>(props.append),
  ]);

  return {
    '@element/progress': {
      color: color ?? 'default',
      size: props.size ?? 'md',
      value: value * 100,
      ...(prepend !== undefined && { prepend }),
      ...(append !== undefined && { append }),
    },
  };
});
