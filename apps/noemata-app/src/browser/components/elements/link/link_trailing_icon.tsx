import { Icon, type SystemStyleObject } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuChevronRight, LuExternalLink, LuFileCode } from 'react-icons/lu';
import type { LinkAnchor } from './use_link_anchor.ts';

/** End margin that aligns a wide trailing icon with the link's `xs` of end padding. */
const WIDE_INSET: SystemStyleObject = { marginInlineEnd: '-0.125em' };

/** Each trailing icon's glyph and the margins that align it with the link text. */
const ICONS: Record<LinkAnchor['icon'], { glyph: ReactNode; inset: SystemStyleObject }> = {
  // The glyph's narrow stroke leaves enough space after the text.
  chevron: { glyph: <LuChevronRight />, inset: { marginInlineEnd: '-0.375em' } },
  external: { glyph: <LuExternalLink />, inset: WIDE_INSET },
  file: { glyph: <LuFileCode />, inset: WIDE_INSET },
};

/** The icon after link text: a chevron, external-link icon, or file icon. */
export function LinkTrailingIcon(props: { icon: LinkAnchor['icon'] }) {
  const { glyph, inset } = ICONS[props.icon];
  return (
    <Icon aria-hidden css={inset}>
      {glyph}
    </Icon>
  );
}
