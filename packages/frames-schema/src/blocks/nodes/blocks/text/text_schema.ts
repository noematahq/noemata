import { ts } from '@noemata/tinyschema';
import type { Definition } from '@noemata/tinyschema';
import type {
  ExpressibleFormat,
  Expressible,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  expressibleFormatSchema,
  expressibleStringSchema,
  asExpressibleSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { PositionedIconInput } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { positionedIconInputSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { isExpression } from '../../../expression.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type {
  ExpressibleFontWeight,
  ExpressibleSize,
  ExpressibleTextColor,
  ExpressibleTextOverflow,
  ExpressibleWhiteSpace,
  FontWeight,
  Size,
  TextColor,
} from '../constants.ts';
import {
  expressibleFontWeightSchema,
  expressibleSizeSchema,
  expressibleTextColorSchema,
  expressibleTextOverflowSchema,
  expressibleWhiteSpaceSchema,
} from '../constants.ts';
import type { BoxProps } from '../layout_options.ts';
import { boxSchemaFields } from '../layout_options.ts';

export type { FontWeight, Size, TextColor };

/**
 * A `text` value: a raw string/number, or an expression resolving to one.
 *
 * One slot over `string | number`, NOT a union of two slots. A union would give
 * each arm its own value type, so a single `@expr/case` could not hold a string
 * branch and a numeric branch — each would be judged against one arm and fail
 * the other.
 */
type ExpressibleText = Expressible<string | number>;

const expressibleTextSchema: Definition<ExpressibleText> = asExpressibleSchema(
  'ExpressibleText',
  ts.oneOf([ts.string(), ts.number()]),
);

/** Styling a span takes, either from its own props or from the block's. */
interface TextSpanStyle {
  color?: ExpressibleTextColor;
  weight?: ExpressibleFontWeight;
  /**
   * Formats a numeric `text` value (bytes, duration, percent, …). Applied
   * only when the resolved value is a number; string values pass through
   * untouched.
   */
  format?: ExpressibleFormat;
}

/** One span of a multi-span `text`, with its own styling. */
export interface TextSpanProps extends TextSpanStyle {
  text: ExpressibleText;
}

/**
 * One entry of a multi-span `text`.
 * - `string` / `number` / `Expression` — shorthand for `{ text: ... }`
 * - `TextSpanProps` — text with its own `color`, `weight`, and `format`
 */
export type TextSpanInput = ExpressibleText | TextSpanProps;

/**
 * A `@block/text` body: one run of text, or a list of spans rendered inline in
 * order within a flowing text run. The block's `color`, `weight`, and `format`
 * apply to every span that does not set its own.
 */
type BlockTextBody = ExpressibleText | TextSpanInput[];

/** The props of `@block/text` beside its box props, which `@block/link` shares. */
export interface TextContentProps extends TextSpanStyle {
  text: BlockTextBody;
  /** Font size and line height. Defaults to `sm`. */
  size?: ExpressibleSize;
  /** Line wrapping, as CSS `white-space`. Defaults to the inherited value, which is `normal`. */
  white_space?: ExpressibleWhiteSpace;
  /**
   * How a line cut off by the box ends, as CSS `text-overflow`. Applies when
   * `white_space` keeps a line from wrapping (`nowrap` or `pre`). Defaults to
   * `ellipsis`.
   */
  text_overflow?: ExpressibleTextOverflow;
  /** Explanation shown in a tooltip on an info icon after the text. */
  description?: ExpressibleString;
}

/**
 * Props for `@block/text`, which places text in a box. The box sizes to the
 * text unless `width` or `height` is set, and wraps text at its parent's width.
 */
export type BlockTextProps = BoxProps &
  TextContentProps & {
    /** Icon beside the text. Takes the text's size and color unless it sets its own. */
    icon?: PositionedIconInput;
  };

/**
 * Progressive input for `@block/text`.
 * - `string` / `number` — shorthand for `{ text: ... }`
 * - `Expression` — resolves to a string or number
 * - `BlockTextProps` — full object
 *
 * A span list is written under `text`, not at the root: a root array is a list
 * of child blocks everywhere else in the grammar (`@block/row`,
 * `@block/column`, `@block/grid`, `@block/layers`).
 */
export type BlockTextInput = ExpressibleText | BlockTextProps;

/** A `BlockTextInput` after an expression resolves. */
export type ResolvedTextInput = string | number | BlockTextProps;

/** Expands the shorthands of a text input into its object form. */
export function normalizeBlockText(input: BlockTextInput): BlockTextProps {
  return typeof input === 'string' || typeof input === 'number' || isExpression(input)
    ? { text: input }
    : input;
}

export type BlockText = {
  '@block/text': BlockTextInput;
};

const textSpanStyleProperties = {
  color: expressibleTextColorSchema,
  weight: expressibleFontWeightSchema,
  format: expressibleFormatSchema,
};

const textSpanPropsSchema = ts.exact<TextSpanProps>()(
  blocksDocument.def(
    'TextSpanProps',
    ts.object(
      { text: expressibleTextSchema, ...textSpanStyleProperties },
      { required: ['text'], additionalProperties: false },
    ),
  ),
);

const textSpanInputSchema = ts.exact<TextSpanInput>()(
  blocksDocument.def('TextSpanInput', ts.oneOf([expressibleTextSchema, textSpanPropsSchema])),
);

const blockTextBodySchema = ts.exact<BlockTextBody>()(
  blocksDocument.def(
    'BlockTextBody',
    ts.oneOf([expressibleTextSchema, ts.array(textSpanInputSchema, { minItems: 1 })]),
  ),
);

/** Schema fields for {@link BoxProps} and {@link TextContentProps}, which `@block/link` also spreads. */
export const textBoxSchemaFields = {
  ...boxSchemaFields,
  text: blockTextBodySchema,
  size: expressibleSizeSchema,
  white_space: expressibleWhiteSpaceSchema,
  text_overflow: expressibleTextOverflowSchema,
  description: expressibleStringSchema,
  ...textSpanStyleProperties,
};

const blockTextPropsSchema = ts.exact<BlockTextProps>()(
  blocksDocument.def(
    'BlockTextProps',
    ts.object(
      { ...textBoxSchemaFields, icon: positionedIconInputSchema },
      { required: ['text'], additionalProperties: false },
    ),
  ),
);

export const blockTextInputSchema = ts.exact<BlockTextInput>()(
  blocksDocument.def('BlockTextInput', ts.oneOf([expressibleTextSchema, blockTextPropsSchema])),
);

export const blockTextSchema = ts.exact<BlockText>()(
  blocksDocument.def(
    'BlockText',
    ts.robject({
      '@block/text': blockTextInputSchema,
    }),
  ),
);
