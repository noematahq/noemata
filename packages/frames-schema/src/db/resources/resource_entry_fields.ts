import {
  queryColumnIdentifierTextSchema,
  queryDataTypeTextSchema,
} from '@noemata/sql/query_fragment.ts';
import {
  queryValueExpressionTextSchema,
  queryWhereExpressionTextSchema,
  queryTableExpressionTextSchema,
} from '@noemata/sql/structured_query.ts';
import { WHOLE_SECONDS_DURATION_PATTERN } from '@noemata/std/duration.ts';
import { ts, type Schema } from '@noemata/tinyschema';
import type {
  ColumnResource,
  IndexKind,
  ProjectionResource,
  RollupField,
  RollupResource,
  RollupVariant,
} from '@noemata/db/resources/db_resource.ts';
import { resourcesDocument } from '../../schema_documents.ts';

// Command specs can import this module without initializing the blocks schema
// modules out of order because it does not import expression schemas.

/** A scalar name becomes a stored column name or part of one. */
const SCALAR_NAME_PATTERN = '^[A-Za-z_][A-Za-z0-9_]*$';

/** Variant keys become part of the variant's physical names. */
const VARIANT_KEY_PATTERN = '^[A-Za-z0-9_]+$';

const nameSchema = ts.string({ minLength: 1 });
/** A column name. */
export const resourceColumnNameSchema: Schema<string> = ts.allOf([
  queryColumnIdentifierTextSchema,
  nameSchema,
]);
const expressionSchema = ts.allOf([queryValueExpressionTextSchema, nameSchema]);
const expressionListSchema = ts.array(expressionSchema, { minItems: 1 });
/** A duration such as `30d`, as retention and grain fields accept it. */
export const resourceDurationSchema: Schema<string> = ts.string({
  pattern: WHOLE_SECONDS_DURATION_PATTERN,
});

const aliasSchema = ts.allOf([
  queryTableExpressionTextSchema,
  ts.string({
    pattern: '^[^#]+$',
    description: "A table alias of the host frame's view, such as `spans`.",
  }),
]);

const rollupFieldSchema = ts.exact<RollupField>()(
  resourcesDocument.def(
    'RollupField',
    ts.anyOf([
      resourceColumnNameSchema,
      ts.object(
        {
          as: ts.object(
            {},
            {
              additionalProperties: expressionSchema,
              propertyNames: ts.string({ pattern: SCALAR_NAME_PATTERN }),
              minProperties: 1,
              description:
                'Scalars the rollup defines, by name, as expressions over the view table.',
            },
          ),
        },
        { required: ['as'], additionalProperties: false },
      ),
    ]),
  ),
);

const rollupVariantSchema = ts.exact<RollupVariant>()(
  resourcesDocument.def(
    'RollupVariant',
    ts.object(
      { grain: resourceDurationSchema, retention: resourceDurationSchema },
      { required: ['grain'], additionalProperties: false },
    ),
  ),
);

/** Literal schemas of the fields of resource entries, by field name. */
export const RESOURCE_FIELD_SCHEMAS: {
  table: Schema<string>;
  from: Schema<string>;
  async: Schema<boolean>;
  expression: Schema<string>;
  type: Schema<string>;
  index: Schema<IndexKind>;
  order_by: Schema<string[]>;
  columns: Schema<string[]>;
  dimensions: Schema<RollupField[]>;
  measures: Schema<RollupField[]>;
  where: Schema<string>;
  variants: Schema<Record<string, RollupVariant>>;
} = {
  table: aliasSchema,
  from: aliasSchema,
  async: ts.boolean(),
  expression: expressionSchema,
  type: ts.allOf([queryDataTypeTextSchema, nameSchema]),
  index: ts.string({ enum: ts.enum('bloom_filter', 'minmax', 'set', 'text') }),
  order_by: expressionListSchema,
  columns: expressionListSchema,
  dimensions: ts.array(rollupFieldSchema),
  measures: ts.array(rollupFieldSchema, { minItems: 1 }),
  where: ts.allOf([queryWhereExpressionTextSchema, nameSchema]),
  variants: ts.object(
    {},
    {
      additionalProperties: rollupVariantSchema,
      propertyNames: ts.string({ pattern: VARIANT_KEY_PATTERN }),
      minProperties: 1,
    },
  ),
};

/** A resource entry of one kind whose resource expressions are evaluated. */
export type EvaluatedKindEntry =
  | { column: ColumnResource & { table: string; async?: boolean } }
  | { projection: ProjectionResource & { table: string; async?: boolean } }
  | { rollup: RollupResource & { from: string; async?: boolean } };

const { table, from, async, expression, type, index, order_by, columns } = RESOURCE_FIELD_SCHEMAS;
const { dimensions, measures, where, variants } = RESOURCE_FIELD_SCHEMAS;

/** A resource entry of one kind with literal field values. */
export const evaluatedKindEntrySchema = ts.exact<EvaluatedKindEntry>()(
  ts.def(
    'EvaluatedResourceKindEntry',
    ts.oneOf([
      ts.robject({
        column: ts.object(
          { table, async, expression, type, index },
          { required: ['table', 'expression'], additionalProperties: false },
        ),
      }),
      ts.robject({
        projection: ts.object(
          { table, async, order_by, columns },
          { required: ['table', 'order_by'], additionalProperties: false },
        ),
      }),
      ts.robject({
        rollup: ts.object(
          { from, async, dimensions, measures, where, variants },
          { required: ['from', 'dimensions', 'measures', 'variants'], additionalProperties: false },
        ),
      }),
    ]),
  ),
);
