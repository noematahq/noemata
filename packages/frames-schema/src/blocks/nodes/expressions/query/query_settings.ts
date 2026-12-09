import type { SQLDialect } from '@noemata/sql/sql_dialect.ts';
import { forbiddenPropertyNames, ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';

/** Statement settings keyed by database dialect; values override connection defaults. */
export type QuerySettings = Partial<Record<SQLDialect, Record<string, string | number | boolean>>>;

const value = ts.oneOf([ts.string(), ts.number(), ts.boolean()]);
const values = ts.object({}, { additionalProperties: value });
/**
 * The deployment's `db.clickhouse.readonly` and `db.clickhouse.compression` set
 * `readonly` and `enable_http_compression`, so a statement may not.
 */
const clickhouseValues = ts.object(
  {},
  {
    additionalProperties: value,
    propertyNames: forbiddenPropertyNames(
      ['readonly', 'enable_http_compression'],
      'Set the read-only level with `db.clickhouse.readonly` and result compression with `db.clickhouse.compression`.',
    ),
  },
);

export const querySettingsSchema = ts.exact<QuerySettings>()(
  blocksDocument.def(
    'QuerySettings',
    ts.object(
      {
        clickhouse: clickhouseValues,
        duckdb: values,
        doris: values,
        generic: values,
      },
      { additionalProperties: false },
    ),
  ),
);
