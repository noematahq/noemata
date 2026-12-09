import { ts } from '@noemata/tinyschema';
import { blocksDocument } from '../../../../schema_documents.ts';
import {
  catalogQueryInputSchema,
  type CatalogQueryInput,
} from '../catalog/catalog_expression_input.ts';

/**
 * Templates declared in the current workspace's `*.templates.json`, frame,
 * page, `*.resources.json`, and `*.connectors.json` files, one row per
 * template of every kind. Templates have no publication plan, so the input
 * has no `plan`.
 */
export type ExprFromTemplates = { '@expr/from_templates': CatalogQueryInput };

export const exprFromTemplatesSchema = ts.exact<ExprFromTemplates>()(
  blocksDocument.def(
    'ExprFromTemplates',
    ts.robject({ '@expr/from_templates': ts.lazy(() => catalogQueryInputSchema) }),
  ),
);
