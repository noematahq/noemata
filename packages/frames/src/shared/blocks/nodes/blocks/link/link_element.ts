import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ResolvedLinkTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { type LinkDisplay } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import type { ElementBoxProps } from '@noemata/frames/shared/blocks/nodes/blocks/box/box_element.ts';
import type { ControlVariant, Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';

interface ElementLinkInput extends ElementBoxProps {
  /**
   * Resolved target, or `null` when it resolved empty — an empty URL, or a
   * required (placeholder) frame param whose value resolved empty. The
   * component then renders the children as plain non-link content.
   */
  to: ResolvedLinkTarget | null;
  /**
   * Whether this link addresses the frame being rendered. Always `false` for a
   * URL target, which names no route to compare against.
   */
  current: boolean;
  display: LinkDisplay;
  size: Size;
  /** Whether an `inline` link shows its trailing chevron, external-link, or file icon. */
  icon: boolean;
  /** Style of a `button` link. */
  variant: ControlVariant;
  children: Block;
}

export type ElementLink = {
  '@element/link': ElementLinkInput;
};
