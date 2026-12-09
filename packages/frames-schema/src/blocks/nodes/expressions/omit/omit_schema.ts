import { ts, type Definition } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  exprKeySelectionInputSchema,
  type ExprKeySelectionInput,
} from '../pick/key_selection_schema.ts';

/**
 * Drops `keys` from the object that `from` resolves to, as `SELECT * EXCEPT`
 * drops columns.
 *
 * @example
 * ```json
 * { "@expr/omit": { "from": { "@expr/get_context": "values" }, "keys": ["path", "name"] } }
 * ```
 */
export type ExprOmit = {
  '@expr/omit': ExprKeySelectionInput;
};

export const exprOmitSchema: Definition<ExprOmit> = blocksDocument.def(
  'ExprOmit',
  ts.robject({
    '@expr/omit': blocksDocument.def('ExprOmitInput', exprKeySelectionInputSchema),
  }),
);
