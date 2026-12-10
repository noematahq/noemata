import type {
  BackgroundColor,
  Size,
  TextColor,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ElementButton } from '@noemata/frames/shared/blocks/nodes/blocks/button/button_element.ts';
import type {
  BlockButtonInput,
  ButtonVariant,
} from '@noemata/frames-schema/blocks/nodes/blocks/button/button_schema.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { positionedIconElement, usePositionedIconValues } from '../icon/positioned_icon.ts';
import { useTriggerableSelection } from '../use_triggerable_detail.ts';

/** A button activation carries no fields of its own. */
const noFields = () => ({});
/** A headless render activates a button the way a click does. */
const clickSample = () => true as const;

/**
 * Reducer for `@block/button`. A click activates `click`: a surface opens
 * with nothing extra in scope, an action runs and the button is busy until it
 * settles.
 */
export default createBlockToElementReducer<BlockButtonInput, ElementButton>((props) => {
  const iconValues = usePositionedIconValues(props.icon);
  const [title, size, variant, color, background, disabled] = useAsyncValue([
    useExpressionValue<string>(props.title),
    useExpressionValue<Size>(props.size),
    useExpressionValue<ButtonVariant>(props.variant),
    useExpressionValue<TextColor>(props.color),
    useExpressionValue<BackgroundColor>(props.background),
    useExpressionValue<boolean>(props.disabled),
  ]);
  const icon = positionedIconElement(useAsyncValue(iconValues));

  const { onActivate, ariaHasPopup, ariaExpanded, children, busy } = useTriggerableSelection<true>(
    props.click,
    noFields,
    clickSample,
    'notify',
  );
  const onClick = useMemo(() => () => onActivate?.(true), [onActivate]);

  return {
    '@element/button': {
      title: title ?? '',
      size: size ?? 'sm',
      variant: variant ?? 'secondary',
      color: color ?? 'default',
      ...(background !== undefined && { background }),
      disabled: disabled ?? false,
      busy,
      ...(icon !== undefined && { icon }),
      onClick,
      ...(ariaHasPopup !== undefined && { ariaHasPopup }),
      ariaExpanded,
      children,
    },
  };
});
