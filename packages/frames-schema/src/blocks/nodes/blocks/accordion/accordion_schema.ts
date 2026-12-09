import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleBoolean } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleBooleanSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';
import type { BlockTextInput } from '../text/text_schema.ts';
import { blockTextInputSchema } from '../text/text_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/** Header and state fields shared by both accordion item forms. */
type BlockAccordionItemFields = {
  /** The header label: the input of `@block/text`, in `sm` text unless it sets its own size. */
  title: BlockTextInput;
  /** A block rendered at the end of the header, outside the toggle. */
  aside?: Block;
  /**
   * Whether the item is expanded. A toggle by the viewer holds until this
   * value changes. Defaults to `true`, or to `true` for the first item only
   * when `multiple` is `false`.
   */
  open?: ExpressibleBoolean;
};

/** Accordion item in array form — `key` defaults to the array index. */
export type BlockAccordionItem = WithBlock<BlockAccordionItemFields & { key?: string }, Block>;

/** Accordion item in record form — key comes from the record key. */
export type BlockAccordionItemEntry = WithBlock<BlockAccordionItemFields, Block>;

/** Props for `@block/accordion`. */
export type BlockAccordionProps = {
  /** Whether multiple panels can be expanded at once. Defaults to `true`. */
  multiple?: boolean;
  items: BlockAccordionItem[] | Record<string, BlockAccordionItemEntry>;
};

type BlockAccordionInput = BlockAccordionProps;

export type BlockAccordion = {
  '@block/accordion': BlockAccordionInput;
};

const blockAccordionItemFields = {
  title: blockTextInputSchema,
  aside: ts.lazy(() => blockSchema),
  open: expressibleBooleanSchema,
};

const blockAccordionItemSchema: Schema<BlockAccordionItem> = withBlockSchema(
  'BlockAccordionItem',
  ts.object({ key: ts.string(), ...blockAccordionItemFields }, { required: ['title'] }),
  ts.lazy(() => blockSchema),
);

const blockAccordionItemEntrySchema: Schema<BlockAccordionItemEntry> = withBlockSchema(
  'BlockAccordionItemEntry',
  ts.object(blockAccordionItemFields, { required: ['title'] }),
  ts.lazy(() => blockSchema),
);

const blockAccordionPropsSchema = ts.exact<BlockAccordionProps>()(
  blocksDocument.def(
    'BlockAccordionProps',
    ts.object(
      {
        multiple: ts.boolean(),
        items: ts.oneOf([
          ts.array(blockAccordionItemSchema),
          ts.object({}, { additionalProperties: blockAccordionItemEntrySchema, minProperties: 1 }),
        ]),
      },
      { required: ['items'] },
    ),
  ),
);

export const blockAccordionSchema = ts.exact<BlockAccordion>()(
  blocksDocument.def(
    'BlockAccordion',
    ts.robject({
      '@block/accordion': blockAccordionPropsSchema,
    }),
  ),
);
