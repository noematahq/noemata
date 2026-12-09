import { Box, chakra, type HTMLChakraProps } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import type { ElementPositionedIcon } from '@noemata/frames/shared/blocks/nodes/blocks/icon/icon_element.ts';
import { NamedIcon } from './named_icon.tsx';
import { resolveTextColorToken } from './resolve_color_token.ts';

/** A slot one line tall, which keeps its content on the first line of text that wraps. */
const LINE_SLOT = {
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: '0',
  height: '1lh',
} as const;

/** The icon in its slot. An `icon_type` that resolves to an empty name renders no slot. */
function IconSlot({ icon }: { icon: ElementPositionedIcon }) {
  if (!icon.iconType) {
    return null;
  }
  return (
    <Box as="span" {...LINE_SLOT}>
      <NamedIcon
        name={icon.iconType}
        size={icon.size}
        color={resolveTextColorToken(icon.color)}
        decorative
      />
    </Box>
  );
}

/**
 * An icon, a label, and a trailing slot, as children of a flex container that
 * takes `iconTextStyle` from `@noemata/ui`. The label can shrink, so a label cut
 * off by the container ends inside its own box, and the icon and trailing slot
 * stay visible.
 */
export function IconText({
  icon,
  trailing,
  labelProps,
  children,
}: {
  icon?: ElementPositionedIcon;
  /** Rendered after the label and the icon, such as a tooltip trigger. */
  trailing?: ReactNode;
  labelProps?: HTMLChakraProps<'span'>;
  children: ReactNode;
}) {
  return (
    <>
      {icon?.position === 'before' && <IconSlot icon={icon} />}
      <chakra.span minW="0" {...labelProps}>
        {children}
      </chakra.span>
      {icon?.position === 'after' && <IconSlot icon={icon} />}
      {trailing !== undefined && <Box {...LINE_SLOT}>{trailing}</Box>}
    </>
  );
}
