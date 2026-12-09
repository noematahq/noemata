import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BlockPageInput } from '@noemata/frames-schema/blocks/nodes/blocks/page/page_schema.ts';
import { isBlock } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { PageSection } from '@noemata/frames-schema/document/page_definition.ts';
import { extractWithBlock } from '../blocks/runtime/hooks/use_with_block.ts';

/**
 * The block a section renders, whichever of the two forms declared it.
 * `undefined` when it declares none, which the schema rejects.
 */
export function sectionBlockOf(section: PageSection): Block | undefined {
  const child = extractWithBlock(section);
  // Cast needed: TS can't correlate variant type+value through a computed key.
  return child ? ({ [child.type]: child.value } as Block) : undefined;
}

/**
 * Resolves {@link PageDefinition.page} to a concrete {@link Block}. A value that
 * is already an `@block/page` block renders as-is; any other block or bare
 * {@link BlockPageInput} is wrapped in `@block/page`. `undefined` becomes an
 * empty fragment, which is what a route with no page document renders.
 *
 * The empty fragment carries `[]` rather than `null`: a host passes this as the
 * `block` of an `@block/frame`, and `extractWithBlock` skips a key whose value
 * is `null`, which would leave that block with no child at all.
 *
 * `nested` is for a section rendering in its page's `@block/outlet`, already
 * inside that page's padding: its own outer padding defaults to `none` so the
 * two do not compound. An authored `padding` still wins, so a section that
 * wants an inset says so.
 */
export function normalizePageContent(
  page: Block | BlockPageInput | undefined,
  options: { nested?: boolean } = {},
): Block {
  if (page === undefined) {
    return { '@block/fragment': [] };
  }
  const wrapped = isBlock(page) && '@block/page' in page;
  if (!options.nested) {
    return wrapped ? page : { '@block/page': page as BlockPageInput };
  }
  const input = (wrapped ? page['@block/page'] : page) as BlockPageInput;
  return { '@block/page': { padding: 'none', ...input } };
}
