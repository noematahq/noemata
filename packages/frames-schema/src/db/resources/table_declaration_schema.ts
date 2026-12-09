import { ts, type Schema } from '@noemata/tinyschema';
import type {
  TableColumn,
  TableEngine,
  TableIndex,
  TableRetention,
} from '@noemata/db/resources/table_declaration.ts';
import { resourcesDocument } from '../../schema_documents.ts';
import {
  RESOURCE_FIELD_SCHEMAS,
  resourceColumnNameSchema,
  resourceDurationSchema,
} from './resource_entry_fields.ts';

/** A table or database name: an identifier that needs no quoting. */
export const TABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

const { expression, type, order_by } = RESOURCE_FIELD_SCHEMAS;

const tableColumnSchema = ts.exact<TableColumn>()(
  resourcesDocument.def(
    'TableColumn',
    ts.object(
      {
        type,
        default: ts.defaults(
          { description: 'Expression for the value of a row inserted without the column.' },
          expression,
        ),
        comment: ts.string(),
        codec: ts.string({
          minLength: 1,
          description:
            "Compression codecs in the database's SQL without the `CODEC(...)` wrapper, such as `Delta(8), ZSTD(1)`.",
        }),
      },
      { required: ['type'], additionalProperties: false },
    ),
  ),
);

const tableIndexSchema = ts.exact<TableIndex>()(
  resourcesDocument.def(
    'TableIndex',
    ts.object(
      {
        expression: ts.defaults(
          { description: 'Indexed expression over the declared columns, such as `lower(Body)`.' },
          expression,
        ),
        type: ts.string({
          minLength: 1,
          description: "Index type in the database's SQL, such as `bloom_filter(0.01)`.",
        }),
        granularity: ts.number({
          minimum: 1,
          multipleOf: 1,
          description: 'Number of index granules that one index entry covers.',
        }),
      },
      { required: ['expression', 'type'], additionalProperties: false },
    ),
  ),
);

const tableRetentionSchema = ts.exact<TableRetention>()(
  resourcesDocument.def(
    'TableRetention',
    ts.object(
      { column: resourceColumnNameSchema, keep: resourceDurationSchema },
      {
        required: ['column', 'keep'],
        additionalProperties: false,
        description: 'A row expires `keep` after the value of `column`.',
      },
    ),
  ),
);

const tableEngineSchema = ts.exact<TableEngine>()(
  resourcesDocument.def(
    'TableEngine',
    ts.taggedUnion([
      ts.robject(
        { merge_tree: ts.object({}, { additionalProperties: false }) },
        { additionalProperties: false },
      ),
      ts.robject(
        {
          replacing_merge_tree: ts.object(
            {
              version: ts.defaults(
                { description: 'The column whose highest value selects the row to keep.' },
                resourceColumnNameSchema,
              ),
              is_deleted: ts.defaults(
                {
                  description: 'A column that marks the kept row as deleted. Requires `version`.',
                },
                resourceColumnNameSchema,
              ),
            },
            { additionalProperties: false },
          ),
        },
        { additionalProperties: false },
      ),
    ]),
  ),
);

// Annotated rather than ts.exact: an index-signature map from
// additionalProperties doesn't infer exactly.
const tableColumnsSchema: Schema<Record<string, TableColumn>> = ts.object(
  {},
  {
    additionalProperties: tableColumnSchema,
    propertyNames: ts.string({ minLength: 1 }),
    minProperties: 1,
    description: 'Columns by name, in table order.',
  },
);

// Annotated for the same reason as the columns map.
const tableIndexesSchema: Schema<Record<string, TableIndex>> = ts.object(
  {},
  {
    additionalProperties: tableIndexSchema,
    propertyNames: ts.string({ pattern: TABLE_NAME_PATTERN.source }),
    description: 'Skip indexes by name.',
  },
);

const tableSettingsSchema: Schema<Record<string, string | number>> = ts.object(
  {},
  {
    additionalProperties: ts.oneOf([ts.string(), ts.number()]),
    propertyNames: ts.string({ pattern: TABLE_NAME_PATTERN.source }),
    description: 'Table settings by name, such as `index_granularity`.',
  },
);

/** Literal schemas of the fields of a `table` entry, by field name. */
export const TABLE_FIELD_SCHEMAS: {
  name: Schema<string>;
  database: Schema<string>;
  managed: Schema<boolean>;
  columns: Schema<Record<string, TableColumn>>;
  engine: Schema<TableEngine>;
  order_by: Schema<string[]>;
  partition_by: Schema<string>;
  retention: Schema<TableRetention>;
  indexes: Schema<Record<string, TableIndex>>;
  settings: Schema<Record<string, string | number>>;
} = {
  name: ts.string({
    pattern: TABLE_NAME_PATTERN.source,
    description: 'Table name. Defaults to the entry key.',
  }),
  database: ts.string({
    pattern: TABLE_NAME_PATTERN.source,
    description: "Database name. Defaults to the deployment's configured default database.",
  }),
  managed: ts.boolean({ description: 'Whether publication creates and alters the table.' }),
  columns: tableColumnsSchema,
  engine: tableEngineSchema,
  order_by,
  partition_by: ts.defaults(
    { description: 'Partition key expression, such as `toDate(Timestamp)`.' },
    expression,
  ),
  retention: tableRetentionSchema,
  indexes: tableIndexesSchema,
  settings: tableSettingsSchema,
};
