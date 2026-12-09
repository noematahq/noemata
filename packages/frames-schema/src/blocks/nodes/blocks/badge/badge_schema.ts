import { ts } from '@noemata/tinyschema';
import type {
  Expressible,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  asExpressibleSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { ExpressibleIconType } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { expressibleIconTypeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ExpressibleBackgroundColor } from '../constants.ts';
import { expressibleBackgroundColorSchema } from '../constants.ts';

/**
 * Surface treatment of the badge.
 * - `default` — filled surface tinted by `color`. `muted` renders as an
 *   outlined ghost chip and `inverted` as a solid dark chip.
 * - `outline` — bordered chip with no fill for every color.
 * - `status` — colored indicator dot followed by the title in plain text.
 * - `level` — 4px palette-colored bar down the left, the title in the
 *   palette's foreground color, and no fill or rounded corners, so a stack
 *   of level badges reads as a color-coded severity list.
 */
export type BadgeVariant = 'default' | 'outline' | 'status' | 'level';

const badgeVariantSchema = ts.exact<BadgeVariant>()(
  blocksDocument.def('BadgeVariant', ts.string(['default', 'outline', 'status', 'level'])),
);

type ExpressibleBadgeVariant = Expressible<BadgeVariant>;

const expressibleBadgeVariantSchema = ts.exact<ExpressibleBadgeVariant>()(
  asExpressibleSchema('ExpressibleBadgeVariant', badgeVariantSchema),
);

/** Structured props for `@block/badge`. */
export interface BlockBadgeProps {
  color?: ExpressibleBackgroundColor;
  title: ExpressibleString;
  variant?: ExpressibleBadgeVariant;
  /** Icon rendered before the title, named like `@block/icon`'s `icon_type`. */
  icon?: ExpressibleIconType;
}

/**
 * Progressive input for `@block/badge`.
 * - `string` — shorthand for `{ title: "..." }`
 * - `Expression` — resolves to a string title
 * - `BlockBadgeProps` — full object
 */
export type BlockBadgeInput = string | ExpressibleString | BlockBadgeProps;

export type BlockBadge = {
  '@block/badge': BlockBadgeInput;
};

const blockBadgePropsSchema = ts.exact<BlockBadgeProps>()(
  blocksDocument.def(
    'BlockBadgeProps',
    ts.object(
      {
        title: expressibleStringSchema,
        color: expressibleBackgroundColorSchema,
        variant: expressibleBadgeVariantSchema,
        icon: expressibleIconTypeSchema,
      },
      { required: ['title'], additionalProperties: false },
    ),
  ),
);

export const blockBadgeSchema = ts.exact<BlockBadge>()(
  blocksDocument.def(
    'BlockBadge',
    ts.robject({
      '@block/badge': ts.oneOf([expressibleStringSchema, blockBadgePropsSchema]),
    }),
  ),
);
