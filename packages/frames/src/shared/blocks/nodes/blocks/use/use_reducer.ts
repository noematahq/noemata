import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockUseInput } from '@noemata/frames-schema/blocks/nodes/blocks/use/use_schema.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { createUseTemplate, type UseTemplate } from '../../../../templates/use_template.ts';
import { useDeclaredId } from '../../../runtime/hooks/use_declared_id.ts';
import { createBlockToBlockReducer } from '../../../util/reducer_helpers.ts';

/**
 * Creates the reducer of a block template use.
 *
 * `useDeclaredId` runs before the template resolves — which suspends while the
 * registry loads — so the id is claimed even on the cycles that never reach the
 * template, and the block is reported by its authored name rather than by its
 * positional path.
 */
function createUseReducer(useBlockTemplate: UseTemplate<Block>) {
  return createBlockToBlockReducer<BlockUseInput, Block>((input) => {
    useDeclaredId(typeof input === 'string' ? undefined : input.id);
    return useAsyncValue(useObservable(useBlockTemplate(input)));
  });
}

/** Reducer for `@block/use_lazy`. */
export const useLazyReducer = createUseReducer(createUseTemplate('block', { lazy: true }));

/** Reducer for `@block/use`. */
export default createUseReducer(createUseTemplate('block', { lazy: false }));
