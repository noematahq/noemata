import type { Definition } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { queryColumnIdentifierTextSchema } from '@noemata/sql/query_fragment.ts';
import {
  queryWhereExpressionSchema,
  queryTableExpressionTextSchema,
} from '@noemata/sql/structured_query.ts';
import type { QueryParamType } from '@noemata/sql/query_node.ts';
import { type FieldFilterOperator } from '@noemata/frames-schema/blocks/field_filter.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/** A SQL predicate with a filter bar label or a table restriction. */
interface ContextExpressionFilter {
  /** The SQL predicate, over the view's columns and scalars. */
  expression: QueryFragment;
  /** The text the filter bar shows. Defaults to the SQL. */
  label?: string;
  /** The view tables the predicate applies to. Every table when omitted. */
  tables?: string[];
}

/** A comparison of one view column with one value. */
interface ContextFieldFilter {
  /** The view column or scalar to compare. */
  column: string;
  /** The value to compare with. */
  value: unknown;
  /** `eq` keeps matching rows, `neq` excludes them. Defaults to `eq`. */
  operator?: FieldFilterOperator;
  /** The value's type. Defaults to `string`. */
  type?: QueryParamType;
  /** The view tables the predicate applies to. Every table when omitted. */
  tables?: string[];
}

/**
 * One filter seeded by `@block/context`'s `filters` option: a SQL predicate,
 * a SQL predicate with a label or tables, or a column comparison.
 */
export type ContextFilter = QueryFragment | ContextExpressionFilter | { field: ContextFieldFilter };

const tablesSchema = ts.array(queryTableExpressionTextSchema);

const contextExpressionFilterSchema = ts.exact<ContextExpressionFilter>()(
  blocksDocument.def(
    'ContextExpressionFilter',
    ts.object(
      { expression: queryWhereExpressionSchema, label: ts.string(), tables: tablesSchema },
      { required: ['expression'], additionalProperties: false },
    ),
  ),
);

// `value` is `unknown`, which defeats the strict `ts.exact` check.
const contextFieldFilterSchema: Definition<ContextFieldFilter> = blocksDocument.def(
  'ContextFieldFilter',
  ts.object(
    {
      column: queryColumnIdentifierTextSchema,
      value: ts.any(),
      operator: ts.string({ enum: ts.enum('eq', 'neq') }),
      type: ts.string({
        enum: ts.enum(
          'string',
          'bool',
          'int32',
          'int64',
          'uint32',
          'uint64',
          'float64',
          'date',
          'datetime',
          'datetime64',
          'json',
        ),
      }),
      tables: tablesSchema,
    },
    { required: ['column', 'value'], additionalProperties: false },
  ),
);

export const contextFilterSchema: Definition<ContextFilter> = blocksDocument.def(
  'ContextFilter',
  ts.oneOf([
    queryWhereExpressionSchema,
    contextExpressionFilterSchema,
    ts.object(
      { field: contextFieldFilterSchema },
      { required: ['field'], additionalProperties: false },
    ),
  ]),
);
