import type { BlockContext } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_schema.ts';
import type { BlockFilterContextInput } from '@noemata/frames-schema/blocks/nodes/blocks/filter_context/filter_context_schema.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { createBlockToBlockReducer } from '../../../util/reducer_helpers.ts';
import { useFilterContextEntries } from './use_filter_context_entries.ts';

export default createBlockToBlockReducer<BlockFilterContextInput, BlockContext>((input) => {
  const block = useWithBlock(input);
  const extend = useFilterContextEntries(true, { inherit: true });

  return useMemo(
    () => ({
      '@block/context': { extend, block },
    }),
    [extend, block],
  );
});
