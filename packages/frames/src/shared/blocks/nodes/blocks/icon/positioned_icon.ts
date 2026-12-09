import type { Size, TextColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { normalizeBlockIcon } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type {
  IconPosition,
  IconType,
  PositionedIconInput,
} from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type { ElementPositionedIcon } from '@noemata/frames/shared/blocks/nodes/blocks/icon/icon_element.ts';
import { resolved, type AsyncValues } from '../../../runtime/async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useBranchScope } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';

type PositionedIconValues = [
  iconType: IconType | undefined,
  position: IconPosition | undefined,
  size: Size | undefined,
  color: TextColor | undefined,
];

const UNSET = resolved(undefined);
const NO_ICON_VALUES: AsyncValues<PositionedIconValues> = [UNSET, UNSET, UNSET, UNSET];

/** Subscribes to the expressible fields of an `icon` prop, when one is authored. */
export function usePositionedIconValues(
  input: PositionedIconInput | undefined,
): AsyncValues<PositionedIconValues> {
  return useBranchScope(input === undefined ? 'unset' : 'authored').run(() => {
    if (input === undefined) {
      return NO_ICON_VALUES;
    }
    const icon = useMemo(() => normalizeBlockIcon(input), [input]);
    return [
      useExpressionValue<IconType>(icon.icon_type),
      useExpressionValue<IconPosition>(icon.position),
      useExpressionValue<Size>(icon.size),
      useExpressionValue<TextColor>(icon.color),
    ];
  });
}

/** Returns the element prop for resolved icon values, or `undefined` without an icon. */
export function positionedIconElement([iconType, position, size, color]: PositionedIconValues):
  ElementPositionedIcon | undefined {
  if (iconType === undefined) {
    return undefined;
  }
  return {
    iconType,
    position: position ?? 'before',
    ...(size !== undefined && { size }),
    ...(color !== undefined && { color }),
  };
}
