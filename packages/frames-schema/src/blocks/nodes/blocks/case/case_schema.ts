import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import {
  caseInputSchema,
  type CaseInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/case/case_schema.ts';
import { blockSchemaRef } from '../block_schema_ref.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@block/case`: a `lookup` or `when` case, as in `@expr/case`,
 * whose results are blocks. The selected block renders as written.
 *
 * @example
 * ```json
 * {
 *   "@block/case": {
 *     "lookup": {
 *       "from": { "@expr/get": "status" },
 *       "cases": {
 *         "ok": { "@block/badge": "Healthy" },
 *         "error": { "@block/badge": "Down" }
 *       },
 *       "default": { "@block/text": "Unknown" }
 *     }
 *   }
 * }
 * ```
 */
export type BlockCaseInput = CaseInput<Block>;

const blockCaseInputSchema = ts.exact<BlockCaseInput>()(
  blocksDocument.def(
    'BlockCaseInput',
    ts.lazy(() => caseInputSchema(blockSchemaRef)),
  ),
);

export type BlockCase = {
  '@block/case': BlockCaseInput;
};

export const blockCaseSchema = ts.exact<BlockCase>()(
  blocksDocument.def(
    'BlockCase',
    ts.robject({
      '@block/case': blockCaseInputSchema,
    }),
  ),
);
