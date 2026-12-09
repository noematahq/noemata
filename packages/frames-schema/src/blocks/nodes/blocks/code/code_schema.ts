import { ts } from '@noemata/tinyschema';
import type {
  Expressible,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  asExpressibleSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Identifier of a highlight.js language (e.g. `typescript`, `python`,
 * `sql`). Unconstrained string — the concrete set is too large to
 * enumerate, but a named `Definition` enables custom autocomplete in
 * environments we control.
 */
export type LanguageId = string;

const languageIdSchema = ts.exact<LanguageId>()(blocksDocument.def('LanguageId', ts.string()));

type ExpressibleLanguageId = Expressible<LanguageId>;

const expressibleLanguageIdSchema = ts.exact<ExpressibleLanguageId>()(
  asExpressibleSchema('ExpressibleLanguageId', languageIdSchema),
);

/** Structured props for `@block/code`. */
interface BlockCodeProps {
  code: ExpressibleString;
  language?: ExpressibleLanguageId;
  /** Wraps long lines instead of scrolling them horizontally. Defaults to `false`. */
  wrap?: boolean;
  /** Shows a line number before each line. Defaults to `false`. */
  line_numbers?: boolean;
  /** The number of lines shown before the block scrolls vertically. Defaults to all lines. */
  max_lines?: number;
  /** Shows a button that copies the code. Defaults to `false`. */
  copy?: boolean;
}

/**
 * Progressive input for `@block/code`.
 * - `string` — shorthand for `{ code: "..." }`
 * - `Expression` — resolves to a code string
 * - `BlockCodeProps` — full object
 */
export type BlockCodeInput = ExpressibleString | BlockCodeProps;

export type BlockCode = {
  '@block/code': BlockCodeInput;
};

const blockCodePropsSchema = ts.exact<BlockCodeProps>()(
  blocksDocument.def(
    'BlockCodeProps',
    ts.object(
      {
        code: expressibleStringSchema,
        language: expressibleLanguageIdSchema,
        wrap: ts.boolean(),
        line_numbers: ts.boolean(),
        max_lines: ts.number({ minimum: 1, multipleOf: 1 }),
        copy: ts.boolean(),
      },
      { required: ['code'], additionalProperties: false },
    ),
  ),
);

export const blockCodeSchema = ts.exact<BlockCode>()(
  blocksDocument.def(
    'BlockCode',
    ts.robject({
      '@block/code': ts.oneOf([expressibleStringSchema, blockCodePropsSchema]),
    }),
  ),
);
