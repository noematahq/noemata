import { ts, type Definition } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import { exprKeySelectionInputSchema, type ExprKeySelectionInput } from './key_selection_schema.ts';

/**
 * Keeps only `keys` of the object that `from` resolves to. Keys absent from
 * the object are left out of the result.
 *
 * @example
 * ```json
 * { "@expr/pick": { "from": { "@expr/get_context": "values" }, "keys": ["service", "threshold"] } }
 * ```
 */
export type ExprPick = {
  '@expr/pick': ExprKeySelectionInput;
};

export const exprPickSchema: Definition<ExprPick> = blocksDocument.def(
  'ExprPick',
  ts.robject({
    '@expr/pick': blocksDocument.def('ExprPickInput', exprKeySelectionInputSchema),
  }),
);
