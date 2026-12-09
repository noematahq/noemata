import { BehaviorSubject, type Observable } from 'rxjs';
import {
  combineLatest,
  distinctUntilChanged,
  filter,
  ignoreElements,
  map,
  merge,
  of,
  scan,
  startWith,
  switchMap,
  withLatestFrom,
} from 'rxjs';
import { q, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { QueryOrderByNames } from '@noemata/sql/structured_query.ts';
import type { Table } from '@noemata/table/table.ts';
import { expr, type BindableInput } from '@noemata/frames-schema/blocks/expression.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExpressibleNumber } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { asExpression } from '@noemata/frames/shared/blocks/nodes/expressible.ts';
import type { QuerySlotFrom } from '../../expressions/data_table/from_source.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { subscribeRelay } from '../../../util/subscribe_relay.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useBindableSubject$ } from '../../../runtime/hooks/use_bindable_state.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import {
  resolvedQueryKey,
  useQueryNode,
  useResolvedQuery,
} from '../../expressions/query/use_query.ts';
import { StructuredUnboundQueryNode } from '../../expressions/query/authored_structured_query_node.ts';
import {
  PROJECTION_SHAPE,
  SHAPE_VALUE,
  unboundQueryShape,
} from '../../expressions/query/wrap_shapes.ts';
import type { ElementPagination } from './pagination_element.ts';

export const DEFAULT_PAGE_SIZE = 10;
const TOTAL_COUNT_ALIAS = '__total';

/**
 * The shape definitions of the identity, count, and page queries over a
 * table's projection, whose lowerings every paged table over a relation
 * expression binds.
 */
export const IDENTITY_SHAPE = unboundQueryShape(q.cached, {
  from: PROJECTION_SHAPE,
  where: SHAPE_VALUE,
});
export const COUNT_SHAPE = unboundQueryShape(q.cached, {
  from: PROJECTION_SHAPE,
  where: SHAPE_VALUE,
  select: { as: { [TOTAL_COUNT_ALIAS]: 'count()' } },
});
export const PAGE_SHAPE = unboundQueryShape(q.cached, {
  from: PROJECTION_SHAPE,
  where: SHAPE_VALUE,
  order_by: SHAPE_VALUE,
  limit: SHAPE_VALUE,
});

/** Stable "no sort" stream. */
export const NO_ORDER_BY$: Observable<QueryOrderByNames | undefined> = of(undefined);

/** One fetched page: its index, its rows, and whether a later page has rows. */
interface Page {
  page: number;
  rows: Table;
  hasNext: boolean;
}

/** A sort to page in, and a key that changes with it. */
export interface PagedQuerySort {
  orderBy$: Observable<QueryOrderByNames | undefined>;
  /** A change of key resets the page to 0. */
  key: (orderBy: QueryOrderByNames | undefined) => string;
}

/** A page size as a whole number of at least 1. */
export function validPageSize(pageSize: number): number {
  return Math.max(1, Math.floor(pageSize));
}

interface PagedQueryOptions {
  /** The rows to page, in a form `@expr/unbound_query` accepts as `from`. */
  from: QuerySlotFrom;
  /** A predicate on the output columns of `from`, or `undefined` for none. */
  where: QueryExpressionNode | undefined;
  /**
   * Whether `from` is a table's projection over the expression of its relation
   * ({@link PROJECTION_SHAPE}), whose wraps bind the lowerings of this
   * module's shape definitions. A `from` of another form keeps its own.
   */
  projected: boolean;
  /** The sort to page in, or `null` for the order of `from`. */
  sort: PagedQuerySort | null;
  pageSize: ExpressibleNumber | undefined;
  /** The bindable zero-based page index; omitted → in-memory state seeded with 0. */
  page: BindableInput<number> | undefined;
  compact: boolean;
  /**
   * Whether to count every row of `from` for the "of N" label. Pass `true`
   * only when `from` is evaluated in memory, where the count costs nothing;
   * a database `from` pages with prev/next alone.
   */
  total: boolean;
}

/** The rows of `from` that `where` keeps, whose key identifies a paging session. */
export function identityQuery(
  from: PagedQueryOptions['from'],
  where: Expression,
  projected: boolean,
): StructuredUnboundQueryNode {
  return new StructuredUnboundQueryNode({ from, where }, projected ? IDENTITY_SHAPE : null);
}

/** The number of rows of `from` that `where` keeps. */
export function countQuery(
  from: PagedQueryOptions['from'],
  where: Expression,
  projected: boolean,
): StructuredUnboundQueryNode {
  return new StructuredUnboundQueryNode(
    { from, where, select: { as: { [TOTAL_COUNT_ALIAS]: 'count()' } } },
    projected ? COUNT_SHAPE : null,
  );
}

/** One page of the rows of `from` that `where` keeps, in the order `orderBy$` emits. */
export function pageQuery(
  from: PagedQueryOptions['from'],
  where: Expression,
  orderBy$: Observable<QueryOrderByNames | undefined>,
  page$: Observable<number>,
  pageSize$: Observable<number>,
  projected: boolean,
): StructuredUnboundQueryNode {
  return new StructuredUnboundQueryNode(
    {
      from,
      where,
      order_by: asExpression(orderBy$),
      limit: expr('@expr/_fn', {
        from: expr('@expr/combine_latest', [asExpression(page$), asExpression(pageSize$)]),
        callback: limitClauseFromPair,
      }),
    },
    projected ? PAGE_SHAPE : null,
  );
}

/**
 * Pages `from` with `LIMIT page_size + 1 OFFSET page * page_size`: the extra
 * row only tells whether a next page exists and is not displayed. With
 * `total`, a parallel `SELECT count()` supplies the "of N" label and clamps a
 * page past the end to the last page. Without it, a page past the end returns
 * no rows, and the hook writes page 0 into a writable `page` binding.
 *
 * Page state:
 *
 * - The page resets to 0 when the resolved `from` (SQL, parameters, window,
 *   `where`), the sort or the page size changes, except on the first
 *   resolution, so a deep-linked page survives load.
 * - `effectivePage$` is the requested page after the total clamp. `startWith`
 *   fetches the requested page immediately, before any count. The effective
 *   page is mirrored into the `page` binding so an external or URL binding
 *   reflects resets and clamps.
 */
export function usePagedQuery(options: PagedQueryOptions): {
  data: Table;
  data$: Observable<Table>;
  paginationElement: ElementPagination;
  pageSize: number;
} {
  const { from, where, sort, compact, total, projected } = options;
  const orderBy$ = sort?.orderBy$ ?? NO_ORDER_BY$;
  const sortKey = sort?.key;
  const [rawPageSize$] = useBindableSubject$<number>(options.pageSize, DEFAULT_PAGE_SIZE);
  const pageSize$ = useMemo(
    () => rawPageSize$.pipe(map(validPageSize), distinctUntilChanged(), abortableShareReplay()),
    [rawPageSize$],
  );
  const [page$, setPage] = useBindableSubject$<number>(options.page, 0);

  const context = useReadableContext();

  // Identifies rows by compiled SQL, bound parameters, window and `where`.
  // Page and sort are tracked separately. For a materialized expression
  // `from`, only `where` changes the key.
  // `where` is a value expression in each wrap, so a wrap with a `where`
  // has the skeleton of one without.
  const whereValue = useMemo(() => asExpression(where), [where]);
  const identity = useMemo(
    () => identityQuery(from, whereValue, projected),
    [from, whereValue, projected],
  );
  const resolved$ = useResolvedQuery(identity, context);
  const resolvedKey$ = useMemo(
    () => resolved$.pipe(map(resolvedQueryKey), distinctUntilChanged()),
    [resolved$],
  );

  // Keep the previous key when `resolvedKey$` is rebuilt for a new `from`.
  // The relay that updates it subscribes after the `compile` calls.
  const session$ = useMemo(() => new BehaviorSubject<string | undefined>(undefined), []);

  // Follows `page$`, and snaps to 0 on a new session except the first.
  const requestedPage$ = useMemo(
    () =>
      combineLatest([session$, page$]).pipe(
        filter((pair): pair is [string, number] => pair[0] !== undefined),
        scan(
          (prev, [key, page]) =>
            prev !== null && key !== prev.key ? { key, page: 0 } : { key, page },
          null as { key: string; page: number } | null,
        ),
        map((state) => state?.page ?? 0),
        distinctUntilChanged(),
        abortableShareReplay(),
      ),
    [session$, page$],
  );

  // Compiled even without `total`, so the memo's hook count stays fixed. The
  // count query runs only when `total$` subscribes to it.
  const countRows$ = useMemo(() => {
    const compilationContext = useReadableContext();
    return useQueryNode(countQuery(from, whereValue, projected), compilationContext);
  }, [from, whereValue, projected]);

  const total$ = useMemo(
    (): Observable<number | null> =>
      total
        ? countRows$.pipe(
            map((rows) => Number(rows.toRecords()[0]?.[TOTAL_COUNT_ALIAS] ?? 0)),
            distinctUntilChanged(),
            abortableShareReplay(),
          )
        : of(null),
    [countRows$, total],
  );

  const effectivePage$ = useMemo(
    () =>
      requestedPage$.pipe(
        switchMap((requested) =>
          combineLatest([total$, pageSize$]).pipe(
            map(([count, pageSize]) =>
              count === null
                ? requested
                : Math.min(requested, Math.max(0, Math.ceil(count / pageSize) - 1)),
            ),
            startWith(requested),
            distinctUntilChanged(),
          ),
        ),
        distinctUntilChanged(),
        abortableShareReplay(),
      ),
    [requestedPage$, total$, pageSize$],
  );

  const slice$ = useMemo(() => {
    const compilationContext = useReadableContext();
    return useQueryNode(
      pageQuery(from, whereValue, orderBy$, effectivePage$, pageSize$, projected),
      compilationContext,
    );
  }, [from, orderBy$, effectivePage$, pageSize$, whereValue, projected]);

  // A slice arrives only after the page it was fetched for, so the latest
  // effective page is that page. The slice's `LIMIT` waits for the session
  // key. If `from` fails to resolve, `resolvedKey$` carries the error to
  // `pageResult$` instead of leaving the page pending.
  const pageResult$ = useMemo(
    () =>
      merge(
        combineLatest([slice$, pageSize$]).pipe(
          withLatestFrom(effectivePage$),
          map(([[rows, pageSize], page]): Page =>
            rows.numRows > pageSize
              ? { page, rows: rows.slice(0, pageSize), hasNext: true }
              : { page, rows, hasNext: false },
          ),
        ),
        resolvedKey$.pipe(ignoreElements()),
      ).pipe(abortableShareReplay()),
    [slice$, pageSize$, effectivePage$, resolvedKey$],
  );
  const rows$ = useMemo(
    () =>
      pageResult$.pipe(
        map((result) => result.rows),
        distinctUntilChanged(),
        abortableShareReplay(),
      ),
    [pageResult$],
  );

  // The relay starts the `from` query and ignores its error. `pageResult$`
  // carries the error to `useObservable` below, which reports it to the block.
  // A `compile` call above can suspend while its compiler loads. If this
  // effect ran before that call, the query could fail before `pageResult$`
  // subscribes, causing the late subscriber to run the query again.
  useEffect(() => {
    const sub = subscribeRelay(
      combineLatest([resolvedKey$, orderBy$, pageSize$]).pipe(
        map(
          ([key, orderBy, pageSize]) => `${key}\u0000${sortKey?.(orderBy) ?? ''}\u0000${pageSize}`,
        ),
        distinctUntilChanged(),
      ),
      (key) => session$.next(key),
    );
    return () => sub.unsubscribe();
  }, [resolvedKey$, orderBy$, pageSize$, session$, sortKey]);

  // Without a total, an empty page past page 0 is past the end: request page 0.
  // A read-only binding keeps its page, and the control shows it empty.
  useEffect(() => {
    if (total || !setPage) {
      return;
    }
    const sub = subscribeRelay(pageResult$, (result) => {
      if (result.rows.numRows === 0 && result.page > 0) {
        setPage(0);
      }
    });
    return () => sub.unsubscribe();
  }, [pageResult$, setPage, total]);

  // Keep a writable page binding in sync with resets and clamps. The write
  // re-enters through `page$` without looping, because `requestedPage$` and
  // `effectivePage$` drop repeated values.
  useEffect(() => {
    if (!setPage) {
      return;
    }
    let lastWritten: number | undefined;
    const sub = subscribeRelay(effectivePage$, (page) => {
      if (page !== lastWritten) {
        lastWritten = page;
        setPage(page);
      }
    });
    return () => sub.unsubscribe();
  }, [effectivePage$, setPage]);

  // Resolve page data and its label inputs together so a cold load suspends once.
  const [result, count, pageSize] = useAsyncValue([
    useObservable(pageResult$),
    useObservable(total$),
    useObservable(pageSize$),
  ]);

  // `setPage` is `undefined` when the `page` binding is read-only; the
  // control then disables navigation.
  const paginationElement = useMemo<ElementPagination>(
    () => ({
      '@element/pagination': {
        loading: false,
        compact,
        page: result.page,
        pageSize,
        rowCount: result.rows.numRows,
        hasNext: result.hasNext,
        total: count,
        onPageChange: setPage,
      },
    }),
    [compact, pageSize, result, count, setPage],
  );

  return { data: result.rows, data$: rows$, paginationElement, pageSize };
}

/**
 * `@expr/_fn` callback: maps a resolved `[page, pageSize]` pair to the
 * `{ limit, offset }` of the page plus one row, which tells whether a next page
 * exists.
 */
function limitClauseFromPair(value: unknown): { limit: number; offset: number } {
  const [page, pageSize] = value as [number, number];
  return { limit: pageSize + 1, offset: page * pageSize };
}
