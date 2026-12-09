import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type {
  Expressible,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { asExpressibleSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { isExpression } from '../../../expression.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ExpressibleSize, ExpressibleTextColor } from '../constants.ts';
import { expressibleSizeSchema, expressibleTextColorSchema } from '../constants.ts';

/**
 * Identifier of an icon (kebab-case): a Lucide name (e.g. `chevron-right`,
 * `triangle-alert`), or an OpenTelemetry `telemetry.sdk.language` value for a
 * programming-language mark (e.g. `python`). Kept as an unconstrained string
 * definition: the concrete
 * set of names is too large to enumerate, but having a named `Definition`
 * enables custom autocomplete in environments we control.
 */
export type IconType = string;

export const iconTypeSchema = ts.exact<IconType>()(blocksDocument.def('IconType', ts.string()));

export type ExpressibleIconType = Expressible<IconType>;

export const expressibleIconTypeSchema: Schema<ExpressibleIconType> = asExpressibleSchema(
  'ExpressibleIconType',
  iconTypeSchema,
);

/** Structured props for `@block/icon`. */
export interface BlockIconProps {
  icon_type: ExpressibleIconType;
  size?: ExpressibleSize;
  color?: ExpressibleTextColor;
}

/**
 * Progressive input for `@block/icon`.
 * - `string` — shorthand for `{ icon_type: "..." }`
 * - `Expression` — resolves to an icon type string
 * - `BlockIconProps` — full object
 */
export type BlockIconInput = string | ExpressibleString | BlockIconProps;

export type BlockIcon = {
  '@block/icon': BlockIconInput;
};

const blockIconPropsSchema = ts.exact<BlockIconProps>()(
  blocksDocument.def(
    'BlockIconProps',
    ts.object(
      {
        icon_type: expressibleIconTypeSchema,
        size: expressibleSizeSchema,
        color: expressibleTextColorSchema,
      },
      { required: ['icon_type'], additionalProperties: false },
    ),
  ),
);

/** Where an icon sits relative to the text beside it. */
export type IconPosition = 'before' | 'after';

const iconPositionSchema = ts.exact<IconPosition>()(
  blocksDocument.def('IconPosition', ts.string(['before', 'after'])),
);

type ExpressibleIconPosition = Expressible<IconPosition>;

const expressibleIconPositionSchema: Schema<ExpressibleIconPosition> = asExpressibleSchema(
  'ExpressibleIconPosition',
  iconPositionSchema,
);

/** An icon placed beside text. */
export interface PositionedIconProps extends BlockIconProps {
  /** Defaults to `before`. */
  position?: ExpressibleIconPosition;
}

/**
 * The `icon` of a block with text.
 * - `string` / `Expression` — shorthand for `{ icon_type: ... }`
 * - `PositionedIconProps` — full object
 */
export type PositionedIconInput = ExpressibleIconType | PositionedIconProps;

/** Expands the shorthands of an icon input into its object form. */
export function normalizeBlockIcon(input: PositionedIconInput): PositionedIconProps {
  return typeof input === 'string' || isExpression(input) ? { icon_type: input } : input;
}

export const positionedIconInputSchema = ts.exact<PositionedIconInput>()(
  blocksDocument.def(
    'PositionedIconInput',
    ts.oneOf([
      expressibleIconTypeSchema,
      ts.object(
        {
          icon_type: expressibleIconTypeSchema,
          size: expressibleSizeSchema,
          color: expressibleTextColorSchema,
          position: expressibleIconPositionSchema,
        },
        { required: ['icon_type'], additionalProperties: false },
      ),
    ]),
  ),
);

export const blockIconSchema = ts.exact<BlockIcon>()(
  blocksDocument.def(
    'BlockIcon',
    ts.robject({
      '@block/icon': ts.oneOf([expressibleIconTypeSchema, blockIconPropsSchema]),
    }),
  ),
);
