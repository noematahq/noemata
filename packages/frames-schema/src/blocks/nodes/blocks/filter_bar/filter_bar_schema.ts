import { ts } from '@noemata/tinyschema';
import {
  queryTableExpressionTextSchema,
  queryWhereExpressionTextSchema,
  type QueryTableExpressionText,
} from '@noemata/sql/structured_query.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { sizeSchema, type Size } from '../constants.ts';

/**
 * An authored (predefined) filter for `@block/filter_bar`. Seeded into
 * the surrounding `FilterContext` when the bar mounts, then owned by
 * the bar like any manually added filter — the reader can disable or
 * remove it.
 */
export type FilterBarFilter = {
  /** Boolean SQL predicate, contributed as an extra AND conjunct. */
  expression: string;
  /** Pill label. Defaults to the expression text. */
  label?: string;
  /** Start disabled: displayed subdued and excluded from queries. */
  disabled?: boolean;
};

export const filterBarFilterSchema = ts.exact<FilterBarFilter>()(
  blocksDocument.def(
    'FilterBarFilter',
    ts.object(
      {
        expression: queryWhereExpressionTextSchema,
        label: ts.string(),
        disabled: ts.boolean(),
      },
      { additionalProperties: false, required: ['expression'] },
    ),
  ),
);

/**
 * Props for `@block/filter_bar`.
 *
 * The bar reads AND writes the surrounding `FilterContext`'s owned
 * filter list: active filters render as pills (each with a
 * disable/enable toggle and a remove button), and a plus button expands
 * an in-place search input for adding filters manually. Filters are
 * combined with AND. Without an enclosing `@block/filter_context` (or
 * frame-root scope) the bar renders empty and additions silently no-op.
 */
export type BlockFilterBarInput = {
  placeholder?: string;
  /** Filters seeded into the surrounding context when the bar mounts. */
  filters?: FilterBarFilter[];
  /**
   * View table the bar's filters apply to. Scope this to the table whose
   * columns the predicates reference so a multi-table view doesn't inject
   * a predicate into a query whose table lacks them — every filter the bar
   * owns (seeded and manually added), its autocomplete, and its validation
   * all scope to it. Omitted → the bar operates across every view table:
   * autocomplete unions their columns (ones present in every table bubble
   * to the top) and committed filters apply to all of them.
   */
  table?: QueryTableExpressionText;
  /**
   * Control size: `sm` (36px, default) or `xs` (32px, dense). Other
   * {@link Size} values clamp to the nearest supported tier.
   */
  size?: Size;
};

const blockFilterBarInputSchema = ts.exact<BlockFilterBarInput>()(
  blocksDocument.def(
    'BlockFilterBarInput',
    ts.object(
      {
        placeholder: ts.string(),
        filters: ts.array(filterBarFilterSchema),
        table: ts.lazy(() => queryTableExpressionTextSchema),
        size: sizeSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

export type BlockFilterBar = {
  '@block/filter_bar': BlockFilterBarInput;
};

export const blockFilterBarSchema = ts.exact<BlockFilterBar>()(
  blocksDocument.def(
    'BlockFilterBar',
    ts.robject({
      '@block/filter_bar': blockFilterBarInputSchema,
    }),
  ),
);
