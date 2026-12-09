import type {
  QueryLimitClause,
  QueryOrderByClause,
  QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import {
  queryLimitClauseSchema,
  queryOrderByClauseSchema,
  queryWhereExpressionSchema,
} from '@noemata/sql/structured_query.ts';
import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../index.ts';

/**
 * Selects files by the frame that hosts them, relative to the route the
 * expression runs on: `self` selects files hosted by that route, `subtree`
 * also selects files hosted by routes below it, and `imports` also selects
 * files hosted by the frames that the views of those routes' frames import,
 * directly or through other imports. Files are compared by the
 * frame of their host: `services/payments/x.workflows.json` is not
 * selected on `services/checkout`. A file in a `{Name}` directory has an
 * unbound host segment, which matches any value. A file with no host frame is
 * owned by the workspace root and matches every scope there. A publication
 * preview (`plan: true`) compares the files that the scope selects.
 */
export type CatalogOwner = 'self' | 'subtree' | 'imports';

const catalogOwnerSchema = ts.exact<CatalogOwner>()(
  blocksDocument.def('CatalogOwner', ts.string(['self', 'subtree', 'imports'])),
);

/** Selects the files that a workspace catalog expression reads. */
export interface CatalogFilterInput {
  /**
   * Workspace path globs. A path that does not start with `@` resolves against
   * the authoring file's directory. A pattern that starts with `!` excludes
   * the files it matches.
   */
  paths?: string[];
  owner?: CatalogOwner;
}

/** Selects rows from a listed table with optional filtering, sorting, and limiting. */
export interface CatalogClausesInput {
  where?: QueryWhereExpression | Expression;
  order_by?: QueryOrderByClause | Expression;
  limit?: QueryLimitClause | Expression;
}

/**
 * Selects workspace catalog files with `filter`, then filters, sorts, and
 * limits the resulting rows with `where`, `order_by`, and `limit`.
 */
export interface CatalogQueryInput extends CatalogClausesInput {
  filter?: CatalogFilterInput;
}

/**
 * Selects catalog rows for publication objects. Set `plan` to include `Change`
 * values from a publication preview of the selected files. The preview
 * compares each object's definition key with the served revision and reruns
 * after each workspace change.
 */
export interface CatalogExpressionInput extends CatalogQueryInput {
  plan?: boolean;
}

const catalogFilterInputSchema = ts.exact<CatalogFilterInput>()(
  blocksDocument.def(
    'CatalogFilterInput',
    ts.object(
      {
        paths: ts.array(ts.string(), { minItems: 1 }),
        owner: catalogOwnerSchema,
      },
      { additionalProperties: false },
    ),
  ),
);

/** The schema of each {@link CatalogClausesInput} field. */
const CATALOG_CLAUSES_INPUT_FIELDS = {
  where: ts.oneOf([queryWhereExpressionSchema, ts.lazy(() => expressionSchema)]),
  order_by: ts.oneOf([queryOrderByClauseSchema, ts.lazy(() => expressionSchema)]),
  limit: ts.oneOf([queryLimitClauseSchema, ts.lazy(() => expressionSchema)]),
};

/** The schema of each {@link CatalogQueryInput} field. */
const CATALOG_QUERY_INPUT_FIELDS = {
  filter: catalogFilterInputSchema,
  ...CATALOG_CLAUSES_INPUT_FIELDS,
};

export const catalogClausesInputSchema = ts.exact<CatalogClausesInput>()(
  blocksDocument.def(
    'CatalogClausesInput',
    ts.object(CATALOG_CLAUSES_INPUT_FIELDS, { additionalProperties: false }),
  ),
);

export const catalogQueryInputSchema = ts.exact<CatalogQueryInput>()(
  blocksDocument.def(
    'CatalogQueryInput',
    ts.object(CATALOG_QUERY_INPUT_FIELDS, { additionalProperties: false }),
  ),
);

export const catalogExpressionInputSchema = ts.exact<CatalogExpressionInput>()(
  blocksDocument.def(
    'CatalogExpressionInput',
    ts.object(
      { ...CATALOG_QUERY_INPUT_FIELDS, plan: ts.boolean() },
      { additionalProperties: false },
    ),
  ),
);
