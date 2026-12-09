import type { BlockRow } from '@noemata/frames-schema/blocks/nodes/blocks/row/row_schema.ts';
import type { BlockQueryBarInput } from '@noemata/frames-schema/blocks/nodes/blocks/query_bar/query_bar_schema.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { createBlockToBlockReducer } from '../../../util/reducer_helpers.ts';

/**
 * Reducer for `@block/query_bar`.
 *
 * Composes `@block/filter_bar` and `@block/timerange` inside a
 * `@block/row`. The timerange binding and `comparison` option go to
 * `@block/timerange`. The optional `filters` and `placeholder` go to the
 * filter bar, which reads and writes FilterContext.
 *
 * The bar claims the full width of whatever it sits in and lets the filter
 * side absorb the slack, so the timerange picker lands on the trailing edge
 * and the filter pills stack up against it — the same end-aligned shape
 * whether the bar is a row of its own or the last item beside a few
 * `@block/field_filter`s.
 */
export default createBlockToBlockReducer<BlockQueryBarInput, BlockRow>((props) => {
  return useMemo(
    () => ({
      '@block/row': {
        width: 'fill',
        items: [
          {
            '@block/box': {
              width: 'fill',
              block: {
                '@block/filter_bar': {
                  ...(props.filters !== undefined && { filters: props.filters }),
                  ...(props.placeholder !== undefined && { placeholder: props.placeholder }),
                },
              },
            },
          },
          {
            '@block/timerange': {
              timerange: props.timerange,
              comparison: props.comparison,
            },
          },
        ],
      },
    }),
    [props.timerange, props.comparison, props.filters, props.placeholder],
  );
});
