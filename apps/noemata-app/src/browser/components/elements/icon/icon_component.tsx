import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementIcon } from '@noemata/frames/shared/blocks/nodes/blocks/icon/icon_element.ts';
import { NamedIcon } from '../util/named_icon.tsx';
import { resolveTextColorToken } from '../util/resolve_color_token.ts';

export const IconComponent: ComponentElement<ElementIcon> = ({ iconType, size, color }) => (
  <NamedIcon name={iconType} size={size} color={resolveTextColorToken(color)} />
);
