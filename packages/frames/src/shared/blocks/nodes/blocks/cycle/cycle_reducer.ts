import { BehaviorSubject } from 'rxjs';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import type { BlockPagination } from '@noemata/frames-schema/blocks/nodes/blocks/pagination/pagination_schema.ts';
import type { BlockCycleInput } from '@noemata/frames-schema/blocks/nodes/blocks/cycle/cycle_schema.ts';
import { useSubjectExpression$ } from '../../../runtime/hooks/use_subject.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { createBlockToBlockReducer } from '../../../util/reducer_helpers.ts';

/**
 * Reducer for `@block/cycle`.
 *
 * Delegates to `@block/pagination` with `page_size: 1` and `compact: true`,
 * handing it an in-memory `BehaviorSubject` (via `@expr/raw`) as its
 * `displayed` sink. Pagination writes the 1-element page into that subject;
 * this reducer unwraps `[item]` → `item` and forwards it to the consumer's
 * `displayed` binding.
 */
export default createBlockToBlockReducer<BlockCycleInput, BlockPagination>((props) => {
  const internalDisplayed$ = useMemo(() => new BehaviorSubject<unknown[]>([]), []);

  const displayed$ = useSubjectExpression$<unknown>(props.displayed);

  useEffect(() => {
    const sub = internalDisplayed$.subscribe((arr) => {
      displayed$.next(arr[0] ?? null);
    });
    return () => sub.unsubscribe();
  }, [internalDisplayed$, displayed$]);

  return {
    '@block/pagination': {
      displayed: asExpression(internalDisplayed$),
      data: props.data,
      compact: true,
      page_size: 1,
    },
  };
});
