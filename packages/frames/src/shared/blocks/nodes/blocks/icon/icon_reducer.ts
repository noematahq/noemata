import type { Size, TextColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementIcon } from '@noemata/frames/shared/blocks/nodes/blocks/icon/icon_element.ts';
import { normalizeBlockIcon } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type {
  BlockIconInput,
  IconType,
} from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';

export default createBlockToElementReducer<BlockIconInput, ElementIcon>((props) => {
  const { icon_type: iconTypeProp, size: sizeProp, color: colorProp } = normalizeBlockIcon(props);

  const [iconType, size, color] = useAsyncValue([
    useExpressionValue<IconType>(iconTypeProp),
    useExpressionValue<Size>(sizeProp),
    useExpressionValue<TextColor>(colorProp),
  ]);

  return {
    '@element/icon': {
      iconType: '',
      size: 'md',
      color: 'default',
      ...(iconType !== undefined && { iconType }),
      ...(size !== undefined && { size }),
      ...(color !== undefined && { color }),
    },
  };
});
