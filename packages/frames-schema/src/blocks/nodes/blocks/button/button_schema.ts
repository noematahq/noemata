import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type {
  Expressible,
  ExpressibleBoolean,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  asExpressibleSchema,
  expressibleBooleanSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { PositionedIconInput } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { positionedIconInputSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type {
  ControlVariant,
  ExpressibleBackgroundColor,
  ExpressibleSize,
  ExpressibleTextColor,
} from '../constants.ts';
import {
  expressibleBackgroundColorSchema,
  expressibleSizeSchema,
  expressibleTextColorSchema,
} from '../constants.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Triggerable } from '../../triggerable.ts';
import { triggerableSchema } from '../../triggerable.ts';

/**
 * How a button looks. `primary` and `secondary` are filled. `link` looks like an
 * inline `@block/link`: text in the first chart color with an underline, as tall
 * as its text.
 */
export type ButtonVariant = ControlVariant | 'link';

const buttonVariantSchema = ts.exact<ButtonVariant>()(
  blocksDocument.def('ButtonVariant', ts.string(['primary', 'secondary', 'link'])),
);

type ExpressibleButtonVariant = Expressible<ButtonVariant>;

const expressibleButtonVariantSchema: Schema<ExpressibleButtonVariant> = asExpressibleSchema(
  'ExpressibleButtonVariant',
  buttonVariantSchema,
);

/** Props for `@block/button`. Clicking runs its `click` triggerable. */
export interface BlockButtonProps {
  title: ExpressibleString;
  click: Triggerable;
  size?: ExpressibleSize;
  /** Defaults to `secondary`. */
  variant?: ExpressibleButtonVariant;
  color?: ExpressibleTextColor;
  /**
   * Fills the button with a palette surface instead of the variant's fill.
   * The variant's text color is replaced by the palette's foreground unless
   * `color` is set.
   */
  background?: ExpressibleBackgroundColor;
  disabled?: ExpressibleBoolean;
  icon?: PositionedIconInput;
}

export type BlockButtonInput = BlockButtonProps;

export type BlockButton = {
  '@block/button': BlockButtonInput;
};

const blockButtonPropsSchema = ts.exact<BlockButtonProps>()(
  blocksDocument.def(
    'BlockButtonProps',
    ts.object(
      {
        title: expressibleStringSchema,
        click: ts.lazy(() => triggerableSchema),
        size: expressibleSizeSchema,
        variant: expressibleButtonVariantSchema,
        color: expressibleTextColorSchema,
        background: expressibleBackgroundColorSchema,
        disabled: expressibleBooleanSchema,
        icon: positionedIconInputSchema,
      },
      { required: ['title', 'click'], additionalProperties: false },
    ),
  ),
);

export const blockButtonSchema = ts.exact<BlockButton>()(
  blocksDocument.def(
    'BlockButton',
    ts.robject({
      '@block/button': blockButtonPropsSchema,
    }),
  ),
);
