import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  BlockLinkInput,
  RowLinkTarget,
} from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { normalizeRowLink } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { literalExtend } from '../context/literal_extend.ts';

/**
 * Desugar a row-scoped link slot into one `@block/link` per row, each wrapped
 * in a `@block/context` binding that row's fields as literals — the mechanism
 * behind `@block/table`'s row links and `@block/waffle`'s cell links. The link
 * reducer resolves the target and `label` against the row context (so a per-row
 * expression in either just works), and the element receives one fully
 * resolved `@element/link` anchor per row, aligned by index. `labelSize` sets
 * the text size of a label its host shows; without it the label takes
 * `@block/text`'s default size.
 */
export function rowLinkNodes(
  link: RowLinkTarget,
  rows: readonly Record<string, unknown>[],
  defaultLabel: ExpressibleString,
  labelSize?: Size,
): Node[] {
  const { type, value } = normalizeRowLink(link);
  const { label, ...target } = value;
  const text = label ?? defaultLabel;
  const linkBlock: Block = {
    // Cast needed: a computed arm key cannot be correlated with its payload
    // type, so no single arm of `BlockLinkInput` is inferred.
    '@block/link': {
      [type]: {
        ...target,
        text,
        ...(labelSize !== undefined && { size: labelSize }),
      },
    } as BlockLinkInput,
  };
  return rows.map((row): Node => ({
    '@block/context': {
      extend: literalExtend(row),
      block: linkBlock,
    },
  }));
}
