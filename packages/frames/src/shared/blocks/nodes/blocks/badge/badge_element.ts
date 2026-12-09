import { type BadgeVariant } from '@noemata/frames-schema/blocks/nodes/blocks/badge/badge_schema.ts';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { IconType } from '@noemata/frames-schema/blocks/nodes/blocks/icon/icon_schema.ts';

interface ElementBadgeInput {
  title: string;
  color: BackgroundColor;
  variant: BadgeVariant;
  /** Present when `icon` is authored. */
  iconType?: IconType;
}

export type ElementBadge = {
  '@element/badge': ElementBadgeInput;
};
