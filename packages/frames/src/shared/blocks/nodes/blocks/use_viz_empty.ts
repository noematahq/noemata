import { map, type Observable } from 'rxjs';
import type { VizEmpty } from '@noemata/frames-schema/blocks/nodes/blocks/viz_empty.ts';
import { isVizEmptyBlock } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty.ts';
import { abortableShareReplay } from '../../util/abortable_share_replay.ts';
import { useExpression$ } from '../../runtime/hooks/use_expression.ts';
import { useMemo } from '../../runtime/hooks/use_memo.ts';

/**
 * Resolve a viz block's authored `empty` into the line to show — `undefined`
 * when nothing was authored, or when a block was authored instead of a message,
 * in which case the block's own default line stands in. See
 * {@link vizEmptyElement}, which applies that default.
 *
 * Returns the stream rather than the resolved value so the caller folds it into
 * the same `combineLatest` as its other channels: unwrapping here would suspend
 * the reducer a second time, after the batch it already waited on, and
 * serialize a message expression behind every other value in the block.
 */
export function useVizEmptyMessage$(empty: VizEmpty | undefined): Observable<string | undefined> {
  const message$ = useExpression$<string>(
    empty !== undefined && !isVizEmptyBlock(empty) ? empty : undefined,
  );

  return useMemo(
    () =>
      message$.pipe(
        map((message) => message),
        abortableShareReplay(),
      ),
    [message$],
  );
}
