import { ts } from '@noemata/tinyschema';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type {
  Expressible,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleStringSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  LinkRouteFields,
  LinkFrameIdFields,
} from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { withBlockSchema } from '../with_block.ts';
import type { WithBlock } from '../with_block.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressibleParamsSchema } from '../frame_reference.ts';
import { SECTION_KEY_PATTERN } from '../../../../document/section_key.ts';
import { isExpression } from '../../../expression.ts';

/**
 * One tab in the `tabs` arm: a label and the content it holds.
 *
 * Its key in `items` is its identity, and what `selected` reads and writes.
 */
type BlockTabsItem = WithBlock<{ title: ExpressibleString }, Block>;

/**
 * The `tabs` arm — an in-page toggle. It owns both halves: which tab is
 * current, and the content of every tab.
 */
export interface BlockTabsSelection {
  /** Bindable selected tab id. Omitted → local state, defaulting to the first. */
  selected?: Expressible<string>;
  /** Tabs by id, in bar order. */
  items: Record<string, BlockTabsItem>;
}

/** The `route` arm of a trigger, carrying the tab's own `title`. */
interface BlockTabsLinkRouteProps extends LinkRouteFields {
  title?: ExpressibleString;
}

/** The `frame_id` arm of a trigger. */
interface BlockTabsLinkFrameIdProps extends LinkFrameIdFields {
  title?: ExpressibleString;
}

/**
 * One trigger in the `links` arm: a route, and the label for it.
 *
 * The `route` and `frame_id` arms of `@block/link`'s grammar, and only those —
 * a strip picks its current trigger by comparing every target against the
 * frame being rendered, so a URL, which names no frame, would be permanently
 * unmarkable and could not take part in most-specific-wins.
 *
 * Each arm also takes the bare route or frame id, with `title` then falling
 * back to it.
 */
export type BlockTabsLinkItem =
  | { route: string | BlockTabsLinkRouteProps }
  | { frame_id: ExpressibleString | BlockTabsLinkFrameIdProps };

/**
 * The `links` arm — a strip that navigates, over the slot its targets render
 * into. It does not own its selection: the frame being rendered settles which
 * trigger is current, and the child block says where the target's document
 * lands.
 *
 * The child is required and is any block. Writing it out rather than defaulting
 * to one keeps every point a route continues at greppable, and leaves room to
 * wrap the slot (padding, a panel) without a second prop.
 */
export type BlockTabsLinks = WithBlock<{ items: BlockTabsLinkItem[] }, Block>;

/**
 * The `children` arm — a strip over the sections of the page it is rendered in,
 * naming `routes.children` keys in bar order.
 *
 * Each key supplies its own title and URL, so the page declares a section once
 * instead of once in `routes.children` and again as a trigger. The strip's own
 * child is the `@block/outlet` those sections render into; a page that wants
 * the outlet somewhere else uses the `links` arm and writes both.
 */
type BlockTabsChildren = string[];

/**
 * Input for `@block/tabs`, as one of three arms.
 *
 * The arms share a look and nothing else: `tabs` holds a selection and the
 * content behind it, `links` holds neither, and `children` reads both from the
 * page it is in. Keeping them apart is what makes `selected` unwriteable on a
 * navigating strip and a `to` unwriteable on an in-page one, rather than a set
 * of props that quietly ignore each other.
 */
export type BlockTabsInput =
  { tabs: BlockTabsSelection } | { links: BlockTabsLinks } | { children: BlockTabsChildren };

export type BlockTabs = {
  '@block/tabs': BlockTabsInput;
};

const blockTabsItemSchema = withBlockSchema(
  'BlockTabsItem',
  ts.robject({ title: expressibleStringSchema }),
  ts.lazy(() => blockSchema),
);

const blockTabsSelectionSchema = ts.exact<BlockTabsSelection>()(
  blocksDocument.def(
    'BlockTabsSelection',
    ts.object(
      {
        selected: expressibleStringSchema,
        items: ts.object({}, { additionalProperties: blockTabsItemSchema, minProperties: 1 }),
      },
      { required: ['items'], additionalProperties: false },
    ),
  ),
);

const blockTabsLinkItemSchema = ts.exact<BlockTabsLinkItem>()(
  blocksDocument.def(
    'BlockTabsLinkItem',
    ts.taggedUnion([
      ts.robject({
        route: ts.oneOf([
          ts.string(),
          ts.object(
            {
              route: expressibleStringSchema,
              params: expressibleParamsSchema,
              title: expressibleStringSchema,
            },
            { required: ['route'], additionalProperties: false },
          ),
        ]),
      }),
      ts.robject({
        frame_id: ts.oneOf([
          expressibleStringSchema,
          ts.object(
            {
              frame_id: expressibleStringSchema,
              query: expressibleParamsSchema,
              title: expressibleStringSchema,
            },
            { required: ['frame_id'], additionalProperties: false },
          ),
        ]),
      }),
    ]),
  ),
);

const blockTabsLinksSchema = withBlockSchema(
  'BlockTabsLinks',
  ts.robject({ items: ts.array(blockTabsLinkItemSchema) }),
  ts.lazy(() => blockSchema),
);

const blockTabsChildrenSchema = ts.exact<BlockTabsChildren>()(
  blocksDocument.def(
    'BlockTabsChildren',
    ts.array(ts.string({ pattern: SECTION_KEY_PATTERN }), { minItems: 1 }),
  ),
);

const blockTabsInputSchema = ts.exact<BlockTabsInput>()(
  blocksDocument.def(
    'BlockTabsInput',
    ts.taggedUnion([
      ts.object(
        { tabs: blockTabsSelectionSchema },
        { required: ['tabs'], additionalProperties: false },
      ),
      ts.object(
        { links: blockTabsLinksSchema },
        { required: ['links'], additionalProperties: false },
      ),
      ts.object(
        { children: blockTabsChildrenSchema },
        { required: ['children'], additionalProperties: false },
      ),
    ]),
  ),
);

export const blockTabsSchema = ts.exact<BlockTabs>()(
  blocksDocument.def(
    'BlockTabs',
    ts.robject({
      '@block/tabs': blockTabsInputSchema,
    }),
  ),
);

/** A trigger's arm, with its bare-string shorthand expanded. */
export type NormalizedTabLink =
  | { type: 'route'; value: BlockTabsLinkRouteProps }
  | { type: 'frame_id'; value: BlockTabsLinkFrameIdProps };

/**
 * Unpack a trigger's arm and expand its shorthand.
 *
 * Pure — no hooks — so it is safe anywhere.
 */
export function normalizeTabLink(item: BlockTabsLinkItem): NormalizedTabLink {
  const variant = fromExternalVariant(item);
  if (variant.type === 'route') {
    const value = variant.value;
    return { type: 'route', value: typeof value === 'string' ? { route: value } : value };
  }
  const value = variant.value;
  return {
    type: 'frame_id',
    value: typeof value === 'string' || isExpression(value) ? { frame_id: value } : value,
  };
}
