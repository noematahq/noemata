import omit from 'lodash-es/omit.js';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockStackProps } from '@noemata/frames-schema/blocks/nodes/blocks/stack/stack_schema.ts';
import type { BlockForeachInput } from '@noemata/frames-schema/blocks/nodes/blocks/foreach/foreach_schema.ts';
import { delegateResult, elementResult, type NodeResolution } from '../../../runtime/reducer.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { omitWithBlock, useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { useForeachContexts } from './use_foreach_contexts.ts';

/** The props of a variant that configure the iteration rather than the container. */
const ITERATION_KEYS = ['from', 'as', 'key', 'item'];

/**
 * Reducer for `@block/foreach`. Renders one item per row of `from` in the
 * container the variant names. `column`, `row`, and `stack` delegate to
 * `@block/stack`, `grid` to `@block/grid` with one cell per row, and
 * `fragment` resolves to an `@element/fragment`; when `key` is set, each item
 * uses its value in that row field as its key.
 */
export default {
  reduce(input: BlockForeachInput): NodeResolution {
    const variant = fromExternalVariant(input);
    const grid = variant.type === 'grid' ? variant.value : undefined;
    const template = useWithBlock(grid ? grid.item : variant.value) as Block;
    const { contexts, childKeys } = useForeachContexts(variant.value, template);
    const container = useMemo(
      () => omit(omitWithBlock(variant.value), ITERATION_KEYS),
      [variant.value],
    );
    const spans = useMemo(() => (grid ? omitWithBlock(grid.item) : undefined), [grid]);

    return useMemo((): NodeResolution => {
      switch (variant.type) {
        case 'fragment':
          return elementResult({
            '@element/fragment': {
              ...(childKeys
                ? {
                    children: Object.fromEntries(
                      childKeys.map((key, index) => [key, contexts[index]]),
                    ),
                    keyed: true,
                  }
                : { children: contexts }),
            },
          });
        case 'grid':
          return delegateResult({
            '@block/grid': {
              ...container,
              items: contexts.map((context) => ({ ...spans, ...context })),
            },
          });
        default:
          return delegateResult({
            '@block/stack': {
              direction: variant.type === 'stack' ? variant.value.direction : variant.type,
              ...(container as Omit<BlockStackProps, 'items' | 'direction'>),
              items: contexts,
            },
          });
      }
    }, [variant.type, variant.value, container, spans, contexts, childKeys]);
  },
};
