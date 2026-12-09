import { ts } from '@noemata/tinyschema';
import {
  expressibleStringSchema,
  type ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressibleSizeSchema, type ExpressibleSize, type Size } from '../constants.ts';
import { contextExtendSchema, type ContextExtend } from '../context/context_extend_schema.ts';

/**
 * Base text size for a prose document. The heading scale, inline code, and code
 * blocks are all relative to it, so this moves the whole document together.
 */
export const DEFAULT_MD_SIZE: Size = 'md';

// An interface: an object type alias gets an implicit index signature, which
// keeps it assignable to `AbstractExpression` so `isExpression` cannot narrow
// it out of `BlockMdInput`.
interface BlockMdOptions {
  /** Base text size. Defaults to {@link DEFAULT_MD_SIZE}. */
  size?: ExpressibleSize;
  /**
   * Context bindings for the Markdown's `frame:` links and cells, using the
   * same format as `@block/context`'s `extend`. A `{Table}` placeholder reads
   * the context value `Table`.
   */
  extend?: ContextExtend;
}

/**
 * Structured props for `@block/md`, with the Markdown source as one variant:
 * - `text` — the Markdown string, or an expression resolving to one.
 *   Top-level `block` and `sql` fences render as cells in literal text and as
 *   code blocks in text from an expression, which can hold telemetry.
 * - `file` — a workspace `.md` file. A path that does not start with `@`
 *   resolves against the directory of the file that contains the block. Cells
 *   in the Markdown file resolve their relative references against that file.
 */
export type BlockMdProps = BlockMdOptions & ({ text: ExpressibleString } | { file: string });

/**
 * Progressive input for `@block/md`.
 * - `string` — shorthand for `{ text: "..." }`
 * - `Expression` — resolves to a Markdown string
 * - `BlockMdProps` — full object
 */
export type BlockMdInput = ExpressibleString | BlockMdProps;

export type BlockMd = {
  '@block/md': BlockMdInput;
};

const blockMdPropsSchema = ts.exact<BlockMdProps>()(
  blocksDocument.def(
    'BlockMdProps',
    ts.oneOf([
      ts.object(
        {
          text: expressibleStringSchema,
          size: expressibleSizeSchema,
          extend: ts.lazy(() => contextExtendSchema),
        },
        { required: ['text'], additionalProperties: false },
      ),
      ts.object(
        {
          file: ts.string({ pattern: '\\.md$' }),
          size: expressibleSizeSchema,
          extend: ts.lazy(() => contextExtendSchema),
        },
        { required: ['file'], additionalProperties: false },
      ),
    ]),
  ),
);

export const blockMdSchema = ts.exact<BlockMd>()(
  blocksDocument.def(
    'BlockMd',
    ts.robject({
      '@block/md': ts.oneOf([expressibleStringSchema, blockMdPropsSchema]),
    }),
  ),
);
