import { ts } from '@noemata/tinyschema';
import {
  expressibleStringSchema,
  type ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Props for the `@expr/autocomplete` expression.
 *
 * - `field` — the column name to autocomplete against.
 * - `value` — optional search prefix. When present, fetches matching
 *   values for the column; when absent, lists column names.
 * - `table` — optional view table to draw suggestions from. Omitted →
 *   every view table that carries the field.
 */
export type ExprAutocompleteInput = {
  field: ExpressibleString;
  value?: ExpressibleString;
  table?: ExpressibleString;
};

/**
 * `@expr/autocomplete` expression type. Produces `AutocompleteItem[]`.
 */
export type ExprAutocomplete = {
  '@expr/autocomplete': ExprAutocompleteInput;
};

const exprAutocompleteInputSchema = ts.exact<ExprAutocompleteInput>()(
  blocksDocument.def(
    'ExprAutocompleteInput',
    ts.object(
      {
        field: ts.lazy(() => expressibleStringSchema),
        value: ts.lazy(() => expressibleStringSchema),
        table: ts.lazy(() => expressibleStringSchema),
      },
      { required: ['field'], additionalProperties: false },
    ),
  ),
);

export const exprAutocompleteSchema = ts.exact<ExprAutocomplete>()(
  blocksDocument.def(
    'ExprAutocomplete',
    ts.robject({
      '@expr/autocomplete': exprAutocompleteInputSchema,
    }),
  ),
);
