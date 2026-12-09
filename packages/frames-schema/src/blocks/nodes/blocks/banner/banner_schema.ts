import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ExpressibleIconType } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { expressibleIconTypeSchema } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { asExpressibleSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { ExpressibleBlock } from '../../expressible_block.ts';
import { expressibleBlockSchema } from '../../expressible_block.ts';
import type { BlockTextInput } from '../text/text_schema.ts';
import { blockTextInputSchema } from '../text/text_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ExpressibleBackgroundColor } from '../constants.ts';
import { expressibleBackgroundColorSchema } from '../constants.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

/**
 * Where the banner's `actions` sit relative to the body.
 * - `center` — beside the body, vertically centered against it, at the
 *   banner's trailing edge. The default.
 * - `bottom` — below the body, at the banner's trailing edge.
 */
export type BannerActionsAlign = 'center' | 'bottom';

const bannerActionsAlignSchema = ts.exact<BannerActionsAlign>()(
  blocksDocument.def('BannerActionsAlign', ts.string(['center', 'bottom'])),
);

export type ExpressibleBannerActionsAlign = Expressible<BannerActionsAlign>;

const expressibleBannerActionsAlignSchema: Schema<ExpressibleBannerActionsAlign> =
  asExpressibleSchema('ExpressibleBannerActionsAlign', bannerActionsAlignSchema);

/** The `actions` block with its alignment. */
export interface BannerActionsProps {
  block: ExpressibleBlock;
  /** Defaults to `center`. */
  align?: ExpressibleBannerActionsAlign;
}

/**
 * The banner's `actions` slot: a block such as a `@block/button` or a
 * `@block/row` of buttons, an expression resolving to one, or the block with
 * an `align`.
 */
export type BannerActions = ExpressibleBlock | BannerActionsProps;

const bannerActionsPropsSchema = ts.exact<BannerActionsProps>()(
  blocksDocument.def(
    'BannerActionsProps',
    ts.object(
      { block: ts.lazy(() => expressibleBlockSchema), align: expressibleBannerActionsAlignSchema },
      { required: ['block'], additionalProperties: false },
    ),
  ),
);

const bannerActionsSchema = ts.exact<BannerActions>()(
  blocksDocument.def(
    'BannerActions',
    ts.oneOf([ts.lazy(() => expressibleBlockSchema), bannerActionsPropsSchema]),
  ),
);

/** The banner's own props; the body block comes from `WithBlock`. */
interface BlockBannerOwnProps {
  /**
   * Tone of the banner, on the `@block/badge` palette. `info`, `warning`,
   * `error`, and `success` tint the surface and the icon with that palette;
   * `default` and `muted` render a neutral surface, and `inverted` a solid
   * dark one. Defaults to `default`.
   */
  color?: ExpressibleBackgroundColor;
  /**
   * Heading above the body: the input of `@block/text`, in semibold `md` text
   * unless it sets its own style.
   */
  title?: BlockTextInput;
  /** Icon rendered before the title and body, named like `@block/icon`'s `icon_type`. */
  icon?: ExpressibleIconType;
  /** Controls rendered at the banner's trailing edge. See {@link BannerActions}. */
  actions?: BannerActions;
}

/**
 * Structured props for `@block/banner`: the tone, title, icon, and actions, plus the
 * body block, authored inline (`"@block/md": …`) or under `block`.
 */
export type BlockBannerProps = WithBlock<BlockBannerOwnProps, Block>;

export type BlockBannerInput = BlockBannerProps;

export type BlockBanner = {
  '@block/banner': BlockBannerInput;
};

const blockBannerOwnPropsSchema = ts.exact<BlockBannerOwnProps>()(
  blocksDocument.def(
    'BlockBannerOwnProps',
    ts.object(
      {
        color: expressibleBackgroundColorSchema,
        title: blockTextInputSchema,
        icon: expressibleIconTypeSchema,
        actions: bannerActionsSchema,
      },
      { required: [] },
    ),
  ),
);

export const blockBannerSchema = ts.exact<BlockBanner>()(
  blocksDocument.def(
    'BlockBanner',
    ts.robject({
      '@block/banner': withBlockSchema(
        'BlockBannerInput',
        blockBannerOwnPropsSchema,
        ts.lazy(() => blockSchema),
      ),
    }),
  ),
);
