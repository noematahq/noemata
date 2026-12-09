import { Box } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LinkAnchorContext, type LinkAnchorProps } from '../link/link_anchor_context.tsx';
import { LINK_OVERLAY_ATTR } from './stretched_link.ts';

const OVERLAY_ANCHOR: LinkAnchorProps = { appearance: 'overlay' };

/**
 * Marks a host's stretched link for {@link LINK_OVERLAY_ATTR} styles. The
 * anchor has no link styling or trailing icon, and the wrapper generates no
 * box.
 */
export function LinkOverlay({ children }: { children: ReactNode }) {
  return (
    <Box as="span" display="contents" {...{ [LINK_OVERLAY_ATTR]: '' }}>
      <LinkAnchorContext.Provider value={OVERLAY_ANCHOR}>{children}</LinkAnchorContext.Provider>
    </Box>
  );
}
