import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import { querySettingsSchema, type QuerySettings } from './query_settings.ts';

/** Execution options authored only at the statement root. */
export type AuthoredQueryExecutionOptions = {
  settings?: QuerySettings;
  /** Server execution budget in milliseconds; passthrough settings take precedence. */
  timeout?: { ms: number; on_timeout: 'partial' | 'reject' };
  /** Include hidden queryable columns when selecting `*`. */
  all_columns?: boolean;
};

export const queryExecutionOptionsSchema = ts.exact<AuthoredQueryExecutionOptions>()(
  blocksDocument.def(
    'QueryExecutionOptions',
    ts.object({
      settings: ts.lazy(() => querySettingsSchema),
      timeout: ts.object(
        {
          ms: ts.number({ minimum: 0 }),
          on_timeout: ts.string(ts.enum('partial', 'reject')),
        },
        { required: ['ms', 'on_timeout'], additionalProperties: false },
      ),
      all_columns: ts.boolean(),
    }),
  ),
);
