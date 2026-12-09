import isEqual from 'lodash-es/isEqual.js';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type {
  BlockFromBlockJSONInput,
  BlockFromBlockJSONProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/from_block_json/from_block_json_schema.ts';
import { ELEMENT_FRAGMENT, isBlock } from '../../../runtime/node.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import type { NodeResolution } from '../../../runtime/reducer.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import { valueFromJSON } from '../../value_from_json.ts';
import { useVizEmptyMessage$ } from '../use_viz_empty.ts';
import { vizEmptyElement } from '../viz_empty.ts';
import { InvalidBlockJSONError } from './from_block_json_errors.ts';

/** The empty-state line when `empty` is a block rather than a message. */
const NO_BLOCKS_MESSAGE = 'Nothing to show.';

/** Whether `value` is a block or a list of blocks. */
function isBlocks(value: unknown): value is AbstractBlock | AbstractBlock[] {
  return isBlock(value) || (Array.isArray(value) && value.every(isBlock));
}

/**
 * The blocks that `value` holds: a block or a list of blocks, given directly
 * or as JSON text. `null` and `undefined` hold none. Throws
 * {@link InvalidBlockJSONError} for any other value.
 */
export function blocksFromJSON(value: unknown): AbstractBlock | AbstractBlock[] | null {
  return valueFromJSON(value, isBlocks, (options) => new InvalidBlockJSONError(value, options));
}

/**
 * Reducer for `@block/from_block_json`. Resolves the value and renders the
 * blocks it holds as the node's children. When the value holds no blocks, it
 * renders the authored `empty` state, or nothing without one. Blocks equal to
 * the previous ones keep their identity, so a source that re-emits a new but
 * equal object does not re-reduce the children.
 */
export default {
  reduce(input: BlockFromBlockJSONInput): NodeResolution {
    const props: BlockFromBlockJSONProps = isExpression(input) ? { value: input } : input;
    const [value, emptyMessage] = useAsyncValue([
      useExpressionValue<unknown>(props.value),
      useObservable(useVizEmptyMessage$(props.empty)),
    ]);
    const previous = useRef<AbstractBlock | AbstractBlock[] | null>(null);
    const blocks = useMemo(() => {
      const next = blocksFromJSON(value);
      if (!isEqual(next, previous.current)) {
        previous.current = next;
      }
      return previous.current;
    }, [value]);
    const isEmpty = blocks === null || (Array.isArray(blocks) && blocks.length === 0);
    const empty =
      props.empty === undefined
        ? null
        : vizEmptyElement(props.empty, emptyMessage, NO_BLOCKS_MESSAGE, isEmpty);
    return elementResult(empty ?? { [ELEMENT_FRAGMENT]: { children: blocks } });
  },
};
