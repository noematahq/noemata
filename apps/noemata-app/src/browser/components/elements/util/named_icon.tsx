import { Icon, type IconProps } from '@chakra-ui/react';
import type { IconType } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';
import { DataIcon } from './data_icon.tsx';

interface NamedIconProps {
  name: IconType | undefined;
  size?: IconProps['size'];
  color?: string;
  /** Hides the icon from assistive technology, for an icon beside text that names it. */
  decorative?: boolean;
}

/**
 * Renders the named icon in a Chakra `Icon` labelled with its name, or nothing
 * when `name` is empty. An expressible `icon_type` resolves to an empty name
 * on rows with nothing to mark, and a childless Chakra `Icon` throws.
 */
export function NamedIcon({ name, size, color, decorative = false }: NamedIconProps) {
  if (!name) {
    return null;
  }
  return (
    <Icon
      size={size}
      color={color}
      {...(decorative ? { 'aria-hidden': true } : { 'aria-label': name })}
    >
      <DataIcon name={name} />
    </Icon>
  );
}
