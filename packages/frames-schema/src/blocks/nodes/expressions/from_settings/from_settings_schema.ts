import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';

/** Which settings `@expr/from_settings` lists. */
export interface ExprFromSettingsFilter {
  /** Dotted keys to list, such as `db.clickhouse.cluster`; all keys when omitted. */
  keys?: string[];
}

/** Input of `@expr/from_settings`. */
export interface ExprFromSettingsInput {
  filter?: ExprFromSettingsFilter;
}

/**
 * Returns the deployment settings recorded with the revision as a table with
 * one row per setting. `key` is the dotted key. `value` is the original string
 * or JSON text for a non-string value.
 *
 * @example
 * ```json
 * { "@expr/from_settings": { "filter": { "keys": ["db.clickhouse.cluster"] } } }
 * ```
 */
export type ExprFromSettings = { '@expr/from_settings': ExprFromSettingsInput };

export const exprFromSettingsSchema = ts.exact<ExprFromSettings>()(
  blocksDocument.def(
    'ExprFromSettings',
    ts.robject({
      '@expr/from_settings': ts.object(
        {
          filter: ts.object(
            { keys: ts.array(ts.string({ minLength: 1 }), { minItems: 1 }) },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
    }),
  ),
);
