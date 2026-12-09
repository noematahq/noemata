import { ts } from '@noemata/tinyschema';
import {
  queryTableExpressionTextSchema,
  type QueryTableExpressionText,
} from '@noemata/sql/structured_query.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Props for `@block/search`.
 *
 * Deliberately minimal. The bar is a write-only filter input: typed
 * text is committed on Enter as a single Filter registered with the
 * surrounding `FilterContext`. The bar owns exactly that one entry —
 * re-committing replaces it, empty Enter removes it, and filters
 * registered by siblings (a `@block/facet` selection, a filter-bar
 * pill) are left alone. The bar does not surface previously-committed
 * filters — they affect siblings through the FilterContext, not
 * through the bar's display. Without an enclosing
 * `@block/filter_context` the bar still renders but commits silently
 * no-op (there's no place to put the filter).
 */
export type BlockSearchInput = {
  placeholder?: string;
  /**
   * View table the predicate applies to. Scope this to the table whose
   * columns the predicate references so a multi-table view doesn't inject
   * the predicate into a query whose table lacks them — the committed
   * filter, autocomplete, and validation all scope to it. Omitted → the
   * bar searches across every view table: autocomplete unions their
   * columns (ones present in every table bubble to the top) and the
   * committed filter applies to all of them.
   */
  table?: QueryTableExpressionText;
};

const blockSearchInputSchema = ts.exact<BlockSearchInput>()(
  blocksDocument.def(
    'BlockSearchInput',
    ts.object(
      {
        placeholder: ts.string(),
        table: ts.lazy(() => queryTableExpressionTextSchema),
      },
      { additionalProperties: false },
    ),
  ),
);

export type BlockSearch = {
  '@block/search': BlockSearchInput;
};

export const blockSearchSchema = ts.exact<BlockSearch>()(
  blocksDocument.def(
    'BlockSearch',
    ts.robject({
      '@block/search': blockSearchInputSchema,
    }),
  ),
);
