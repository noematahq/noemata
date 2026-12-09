import { combineLatest, map, type Subject } from 'rxjs';
import { toArray } from '@noemata/std/to_array.ts';
import type { ElementPagination } from '@noemata/frames/shared/blocks/nodes/blocks/pagination/pagination_element.ts';
import type { BlockPaginationInput } from '@noemata/frames-schema/blocks/nodes/blocks/pagination/pagination_schema.ts';
import {
  isTaggedQuery,
  type TaggedQuery,
} from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { subscribeRelay } from '../../../util/subscribe_relay.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useBindableState } from '../../../runtime/hooks/use_bindable_state.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useBranchScope } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useSubjectExpression$ } from '../../../runtime/hooks/use_subject.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';
import { DEFAULT_PAGE_SIZE, usePagedQuery, validPageSize } from './use_paged_query.ts';

/**
 * Reducer for `@block/pagination`.
 *
 * Writes the current page of `data` into the writable `displayed` binding and
 * renders an `@element/pagination` control. A tagged query `data` pages in the
 * database with prev/next and no total; any other `data` is evaluated whole and
 * sliced in memory, with its length as the total.
 */
export default createBlockToElementReducer<BlockPaginationInput, ElementPagination>((props) => {
  const displayed$ = useSubjectExpression$<unknown[]>(props.displayed);
  const { data } = props;
  return useBranchScope(isTaggedQuery(data) ? 'query' : 'items').run(() =>
    isTaggedQuery(data) ? useQueryPages(props, data, displayed$) : useItemPages(props, displayed$),
  );
});

/** Pages a tagged query with `LIMIT`/`OFFSET` through {@link usePagedQuery}. */
function useQueryPages(
  props: BlockPaginationInput,
  data: TaggedQuery,
  displayed$: Subject<unknown[]>,
): ElementPagination {
  const { data$, paginationElement } = usePagedQuery({
    from: data,
    where: undefined,
    projected: false,
    sort: null,
    pageSize: props.page_size,
    page: props.page,
    compact: props.compact ?? false,
    total: false,
  });
  useEffect(() => {
    const sub = subscribeRelay(data$, (rows) => displayed$.next(toArray(rows)));
    return () => sub.unsubscribe();
  }, [data$, displayed$]);
  return paginationElement;
}

/**
 * Slices the evaluated items of `data`. A page past the end shows the last page,
 * which is written back into a writable `page` binding.
 */
function useItemPages(
  props: BlockPaginationInput,
  displayed$: Subject<unknown[]>,
): ElementPagination {
  const data$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile(props.data, compilationContext).pipe(
      map((items) => toArray(items)),
      abortableShareReplay(),
    );
  }, [props.data]);

  const pageSize$ = useMemo(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    return compile(props.page_size ?? DEFAULT_PAGE_SIZE, compilationContext).pipe(
      map(validPageSize),
    );
  }, [props.page_size]);

  const [requested, setPage] = useBindableState<number>(props.page, 0);

  const page$ = useMemo(
    () =>
      combineLatest([data$, pageSize$]).pipe(
        map(([all, pageSize]) => {
          const lastPage = Math.max(0, Math.ceil(all.length / pageSize) - 1);
          const page = Math.min(requested, lastPage);
          const offset = page * pageSize;
          return {
            page,
            pageSize,
            items: all.slice(offset, offset + pageSize),
            hasNext: offset + pageSize < all.length,
            total: all.length,
          };
        }),
        abortableShareReplay(),
      ),
    [data$, pageSize$, requested],
  );

  useEffect(() => {
    const sub = subscribeRelay(page$, ({ page, items }) => {
      displayed$.next(items);
      if (setPage && page !== requested) {
        setPage(page);
      }
    });
    return () => sub.unsubscribe();
  }, [page$, displayed$, setPage, requested]);

  const { page, pageSize, items, hasNext, total } = useAsyncValue(useObservable(page$));

  return {
    '@element/pagination': {
      loading: false,
      compact: props.compact ?? false,
      page,
      pageSize,
      rowCount: items.length,
      hasNext,
      total,
      onPageChange: setPage,
    },
  };
}
