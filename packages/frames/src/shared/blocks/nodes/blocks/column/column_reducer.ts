import type { BlockStack } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import type {
  BlockColumnInput,
  BlockColumnProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/column/column_schema.ts';
import { createBlockToBlockReducer } from '../../../util/reducer_helpers.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';

function normalizeProps(props: BlockColumnInput): BlockColumnProps {
  if (Array.isArray(props)) {
    return { items: props };
  }
  return props;
}

/** Reducer for `@block/column`. Delegates to `@block/stack` with `direction: 'column'`. */
export default createBlockToBlockReducer<BlockColumnInput, BlockStack>((input) => {
  const {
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
  } = normalizeProps(input);

  return useMemo(() => {
    return {
      '@block/stack': {
        direction: 'column',
        ...(gap !== undefined && { gap }),
        ...(alignItems !== undefined && { align_items: alignItems }),
        ...(justifyContent !== undefined && { justify_content: justifyContent }),
        ...(width !== undefined && { width }),
        ...(height !== undefined && { height }),
        ...(padding !== undefined && { padding }),
        ...(divider !== undefined && { divider }),
        ...(color !== undefined && { color }),
        ...(backgroundColor !== undefined && { background_color: backgroundColor }),
        items,
      },
    };
  }, [
    items,
    gap,
    alignItems,
    justifyContent,
    width,
    height,
    padding,
    divider,
    color,
    backgroundColor,
  ]);
});
