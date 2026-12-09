import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { BoxOverflow } from '@noemata/frames-schema/blocks/nodes/blocks/layout_options.ts';
import type { ResolvedLinkTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import type {
  Height,
  JustifyContent,
  Spacing,
  Width,
} from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

/**
 * Element output for `@element/panel`.
 *
 * - `chrome` — whether the card surface (background, border) renders
 * - `link` — target of the title link; omitted when no link is authored or
 *   the target resolves empty
 * - `padding` — resolved inner inset (defaults applied by the reducer)
 * - `elevatedPadding` — inset on an elevated surface; defaults to `none` and is
 *   omitted when `padding` is authored or `chrome` is `false`
 * - `gap` — resolved header↔body spacing
 * - `justifyContent` — distributes free vertical space around the header and
 *   body; omitted when `justify_content` is unauthored
 * - `width`/`height` — optional box sizing
 * - `overflow` — how the panel body displays content taller than its height;
 *   the box component applies this setting
 *
 * Uses named children slots:
 * - `title` — optional `@block/text`; omitted when no title is set, so the
 *   component can drop the header
 * - `description` — optional `@block/tooltip` holding the authored description,
 *   rendered as an info icon after the title; omitted when unauthored
 * - `aside` — optional block rendered in the header opposite the title
 *   (controls that modify the panel's content); omitted when unauthored
 * - `body` — the panel's main content block
 */
export type ElementPanelInput = {
  chrome: boolean;
  link?: ResolvedLinkTarget;
  padding: Spacing;
  elevatedPadding?: Spacing;
  gap: Spacing;
  justifyContent?: JustifyContent;
  width?: Width;
  height?: Height;
  overflow: BoxOverflow;
  children: {
    title?: Block;
    description?: Block;
    aside?: Block;
    /**
     * Controls the body's block contributes to the header, rendered after
     * `aside` (a table's column selector). Already reduced, since the block
     * owns their state.
     */
    actions?: Node;
    /**
     * The panel's main content. A standalone `@block/panel` supplies an
     * unreduced {@link Block}; a self-paneling viz block supplies its
     * already-reduced element — both are {@link Node}.
     */
    body: Node;
  };
};

export type ElementPanel = {
  '@element/panel': ElementPanelInput;
};
