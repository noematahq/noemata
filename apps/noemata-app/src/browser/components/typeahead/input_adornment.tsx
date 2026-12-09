import { Box } from '@chakra-ui/react';
import type { ReactNode } from 'react';

/**
 * A glyph overlaid on a trigger input — the leading icon or trailing dropdown
 * affordance shared by the timerange picker and the Option element. It floats
 * over the field (the host adds the matching `pl`/`pr` on the input itself,
 * typically `2xl`/`xl`) and is transparent to pointer events so clicks land on
 * the input. The `2.5` inset is an exact overlay-alignment metric: it centres
 * a 14px glyph inside the input's `2xl`/`xl` end padding. `center` centres the
 * glyph in an input with no text, such as an icon-only trigger.
 */
const ADORNMENT_POSITION = {
  start: { left: '2.5', top: '50%', transform: 'translateY(-50%)' },
  end: { right: '2.5', top: '50%', transform: 'translateY(-50%)' },
  center: { left: '50%', top: '50%', transform: 'translate(-50%, -50%)' },
} as const;

export function InputAdornment({
  side,
  children,
}: {
  side: 'start' | 'end' | 'center';
  children: ReactNode;
}) {
  return (
    <Box
      position="absolute"
      {...ADORNMENT_POSITION[side]}
      color={side === 'end' ? 'fg.subtle' : 'fg.muted'}
      pointerEvents="none"
      display="flex"
      alignItems="center"
    >
      {children}
    </Box>
  );
}
