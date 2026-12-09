import { createContext, type RefCallback } from 'react';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';

/** Attributes a host sets on the anchor that `@element/link` renders beneath it. */
export interface LinkAnchorProps {
  tabIndex?: number;
  'aria-haspopup'?: TriggerableAriaHasPopup;
  /** Receives the anchor, and `null` when it unmounts. Not called for an empty link target. */
  ref?: RefCallback<HTMLAnchorElement>;
  /**
   * Replaces the link's own display. `overlay` renders an unstyled anchor
   * without a trailing icon for a stretched link that covers its host. `text`
   * renders an anchor in the text-link style around the link's text, without
   * a trailing icon, so the text keeps the host's size and truncation.
   */
  appearance?: 'overlay' | 'text';
}

/** Lets a host set attributes on anchors rendered by pre-rendered `@element/link` nodes. */
export const LinkAnchorContext = createContext<LinkAnchorProps | null>(null);
