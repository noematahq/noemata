import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import { ts } from '@noemata/tinyschema';
import {
  queryTableExpressionTextSchema,
  type QueryTableExpressionText,
} from '@noemata/sql/structured_query.ts';
import type {
  ExpressibleNumber,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleNumberSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Expression } from '../../expressions/index.ts';
import { expressionSchema } from '../../expressions/index.ts';

/**
 * Whether the value list carries a search input, and what it says when empty.
 * `true` uses `Search <field>…`; the object form names its own placeholder,
 * which is required there — it is the only thing that form carries which `true`
 * cannot, so leaving it optional would make `{}` a second spelling of `true`.
 */
export type FacetSearch = boolean | { placeholder: ExpressibleString };

const facetSearchSchema = ts.exact<FacetSearch>()(
  ts.oneOf([
    ts.boolean(),
    ts.object(
      { placeholder: expressibleStringSchema },
      {
        required: ['placeholder'],
        additionalProperties: false,
      },
    ),
  ]),
);

/** The search input's state, resolved from the progressive {@link FacetSearch}. */
export function normalizeFacetSearch(searchable: FacetSearch | undefined): {
  enabled: boolean;
  placeholder: ExpressibleString | undefined;
} {
  if (typeof searchable === 'object') {
    return { enabled: true, placeholder: searchable.placeholder };
  }
  return { enabled: searchable === true, placeholder: undefined };
}

/**
 * Props for `@block/facet` — a labeled, single-field value filter.
 *
 * Renders the field's values as an inline checkbox list; with `searchable`, a
 * search input above the list narrows the values as the reader types. The
 * selection pushes a `<field> IN (…)` predicate into the surrounding
 * `FilterContext`.
 */
export type BlockFacetInput = {
  /** Column name to facet on. */
  field: string;
  /**
   * View table the predicate applies to. Scope this to the table that defines
   * `field` so a multi-table view doesn't inject the column into a query whose
   * table lacks it. Omitted → applies to every table.
   */
  table?: QueryTableExpressionText;
  /**
   * Header label. Defaults to `field`; pass `false` to omit the header entirely
   * — e.g. when the facet sits inside an `@block/accordion` that supplies its
   * own heading.
   */
  title?: ExpressibleString | false;
  /**
   * Selected-values binding. Omitted → an in-memory `@expr/state` seeded `[]`.
   * Share a named state across blocks to coordinate selections.
   */
  selected?: Expression;
  /** Max values shown. Selected values beyond the cap stay visible. Default `5`. */
  limit?: ExpressibleNumber;
  /** Add a search input above the list that narrows the values. See {@link FacetSearch}. */
  searchable?: FacetSearch;
};

const blockFacetInputSchema = ts.exact<BlockFacetInput>()(
  blocksDocument.def(
    'BlockFacetInput',
    ts.object(
      {
        field: queryColumnIdentifierTextSchema,
        table: ts.lazy(() => queryTableExpressionTextSchema),
        title: ts.oneOf([expressibleStringSchema, ts.boolean(false)]),
        selected: ts.lazy(() => expressionSchema),
        limit: expressibleNumberSchema,
        searchable: facetSearchSchema,
      },
      { additionalProperties: false, required: ['field'] },
    ),
  ),
);

export type BlockFacet = {
  '@block/facet': BlockFacetInput;
};

export const blockFacetSchema = ts.exact<BlockFacet>()(
  blocksDocument.def(
    'BlockFacet',
    ts.robject({
      '@block/facet': blockFacetInputSchema,
    }),
  ),
);
