import { Box, Portal } from '@chakra-ui/react';
import type { CSSProperties, ReactNode } from 'react';

/** Gap between the cursor and the tooltip, in px. */
const CURSOR_GAP = 12;

/**
 * Positions a chart tooltip at the cursor, carrying over the qualities of the
 * plot crosshair tooltip:
 *
 * - **Escapes `overflow: hidden`** — renders through a `Portal` with
 *   `position: fixed` in viewport (client) coordinates, so the chart
 *   container's clipping never cuts the tooltip off near an edge.
 * - **Auto-flips** — anchors to whichever side keeps it on screen, based on
 *   which viewport half the cursor is in (the same midpoint test the crosshair
 *   uses), so it never runs off the right or bottom.
 * - **No animation** — appears instantly; no fade/scale that would lag the
 *   pointer.
 * - **Positioned through `style`, not Chakra props** — a style prop is
 *   serialized into a fresh Emotion class per distinct value, so anchoring with
 *   `left={`${x}px`}` would mint a stylesheet rule on every pointer move.
 */
export function CursorTooltip({
  clientX,
  clientY,
  children,
}: {
  clientX: number;
  clientY: number;
  children: ReactNode;
}) {
  const flipX = clientX > window.innerWidth / 2;
  const flipY = clientY > window.innerHeight / 2;

  // Anchor to the side the tooltip grows toward — `right`/`bottom` when
  // flipped — rather than anchoring with `left`/`top` and shifting via a
  // percentage transform. A `position: fixed` box with only `left` set
  // shrink-fits its width against the space to its right, so anchoring left
  // near the right edge collapses the width before the flip transform moves
  // it into the open space, truncating the content.
  const anchor: CSSProperties = {
    position: 'fixed',
    ...(flipX
      ? { right: `${window.innerWidth - clientX + CURSOR_GAP}px` }
      : { left: `${clientX + CURSOR_GAP}px` }),
    ...(flipY
      ? { bottom: `${window.innerHeight - clientY + CURSOR_GAP}px` }
      : { top: `${clientY + CURSOR_GAP}px` }),
  };

  return (
    <Portal>
      <Box style={anchor} pointerEvents="none" zIndex={1500}>
        {children}
      </Box>
    </Portal>
  );
}
