import type {
  BackgroundColor,
  Columns,
  Height,
  Rows,
  Spacing,
  TextColor,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type {
  BoxOverflow,
  BoxProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/layout_options.ts';
import type { ElementBoxProps } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import { resolved, type AsyncValues } from '../../../runtime/async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useBranchScope } from '../../../runtime/hooks/use_keyed_scopes.ts';

type UncommonBoxValues = [
  width: Width | undefined,
  height: Height | undefined,
  maxWidth: Columns | undefined,
  maxHeight: Rows | undefined,
  padding: Spacing | undefined,
  backgroundColor: BackgroundColor | undefined,
  border: boolean | undefined,
];

type BoxValues = [...UncommonBoxValues, color: TextColor | undefined];

const UNSET = resolved(undefined);
const NO_UNCOMMON_VALUES: AsyncValues<UncommonBoxValues> = [
  UNSET,
  UNSET,
  UNSET,
  UNSET,
  UNSET,
  UNSET,
  UNSET,
];

/** Subscribes to the expressible box props and returns their resolved values. */
export function useBoxValues(props: BoxProps): AsyncValues<BoxValues> {
  const authored =
    props.width !== undefined ||
    props.height !== undefined ||
    props.max_width !== undefined ||
    props.max_height !== undefined ||
    props.padding !== undefined ||
    props.background_color !== undefined ||
    props.border !== undefined;
  const uncommon = useBranchScope(authored ? 'authored' : 'unset').run(
    (): AsyncValues<UncommonBoxValues> =>
      authored
        ? [
            useExpressionValue<Width>(props.width),
            useExpressionValue<Height>(props.height),
            useExpressionValue<Columns>(props.max_width),
            useExpressionValue<Rows>(props.max_height),
            useExpressionValue<Spacing>(props.padding),
            useExpressionValue<BackgroundColor>(props.background_color),
            useExpressionValue<boolean>(props.border),
          ]
        : NO_UNCOMMON_VALUES,
  );
  return [...uncommon, useExpressionValue<TextColor>(props.color)];
}

/** Returns the element props for resolved box values, omitting the unauthored ones. */
export function boxElementProps(
  [width, height, maxWidth, maxHeight, padding, backgroundColor, border, color]: BoxValues,
  overflow: BoxOverflow | undefined,
): ElementBoxProps {
  return {
    ...(width !== undefined && { width }),
    ...(height !== undefined && { height }),
    ...(maxWidth !== undefined && { maxWidth }),
    ...(maxHeight !== undefined && { maxHeight }),
    ...(padding !== undefined && { padding }),
    ...(color !== undefined && { color }),
    ...(backgroundColor !== undefined && { backgroundColor }),
    ...(border === true && { border }),
    ...(overflow !== undefined && { overflow }),
  };
}
