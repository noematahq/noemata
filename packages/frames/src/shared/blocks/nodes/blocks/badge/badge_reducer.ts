import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { IconType } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type { ElementBadge } from '@noemata/frames/shared/blocks/nodes/blocks/badge/badge_element.ts';
import type {
  BadgeVariant,
  BlockBadgeInput,
  BlockBadgeProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/badge/badge_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';

/** Normalize progressive `BlockBadgeInput` into `BlockBadgeProps`. */
function normalizeProps(props: BlockBadgeInput): BlockBadgeProps {
  if (typeof props === 'string') {
    return { title: props };
  }
  if (isExpression(props)) {
    return { title: props };
  }
  return props;
}

/** Reducer for `@block/badge`. */
export default createBlockToElementReducer<BlockBadgeInput, ElementBadge>((props) => {
  const {
    title: titleProp,
    color: colorProp,
    variant: variantProp,
    icon: iconTypeProp,
  } = normalizeProps(props);

  const [title, color, variant, iconType] = useAsyncValue([
    useExpressionValue<string>(titleProp),
    useExpressionValue<BackgroundColor>(colorProp),
    useExpressionValue<BadgeVariant>(variantProp),
    useExpressionValue<IconType>(iconTypeProp),
  ]);

  return {
    '@element/badge': {
      color: 'default',
      title: '',
      variant: 'default',
      ...(title !== undefined && { title }),
      ...(color !== undefined && { color }),
      ...(variant !== undefined && { variant }),
      ...(iconType !== undefined && { iconType }),
    },
  };
});
