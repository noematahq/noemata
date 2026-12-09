import type { ElementBox } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import type { BlockBoxInput } from '@noemata/frames-schema/blocks/nodes/blocks/box/box_schema.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { boxElementProps, useBoxValues } from './box_values.ts';

/** Resolves `@block/box` props for the element. `padding` defaults to `none`. */
export default createBlockToElementReducer<BlockBoxInput, ElementBox>((props) => {
  const children = useWithBlock(props);

  const box = boxElementProps(useAsyncValue(useBoxValues(props)), props.overflow);

  return {
    '@element/box': {
      ...box,
      padding: box.padding ?? 'none',
      children: children,
    },
  };
});
