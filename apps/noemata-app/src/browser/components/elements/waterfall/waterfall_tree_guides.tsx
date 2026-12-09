import { Fragment } from 'react';
import { Box } from '@chakra-ui/react';
import type { TreeGuide } from './compute_tree_guides.ts';
import { TREE_STEP } from './waterfall.ts';

const LINE_COLOR = 'border.emphasized';

/**
 * Draws contiguous hierarchy lines for one tree row from its {@link TreeGuide}.
 *
 * - Ancestor columns render a full-height vertical (touching the rows above and
 *   below, so the lines read as one continuous stroke).
 * - The last column is the row's elbow: a vertical from the top to the row
 *   middle (continuing to the bottom when more siblings follow) plus a
 *   horizontal stub that meets the toggle column's left edge — so the line
 *   points exactly at the expand/collapse control.
 *
 * Absolutely positioned and non-interactive; it overlays the indent gutter.
 */
export function WaterfallTreeGuides({ verticals }: { verticals: TreeGuide }) {
  const depth = verticals.length;
  if (depth === 0) {
    return null;
  }

  return (
    <Box
      position="absolute"
      left={0}
      top={0}
      h="100%"
      w={`${depth * TREE_STEP}px`}
      pointerEvents="none"
      aria-hidden
    >
      {verticals.map((continues, j) => {
        const center = j * TREE_STEP + TREE_STEP / 2;
        const isElbow = j === depth - 1;

        if (isElbow) {
          return (
            <Fragment key={j}>
              <Box
                position="absolute"
                left={`${center}px`}
                top={0}
                h={continues ? '100%' : '50%'}
                w="1px"
                bg={LINE_COLOR}
              />
              <Box
                position="absolute"
                left={`${center}px`}
                top="50%"
                w={`${TREE_STEP / 2}px`}
                h="1px"
                bg={LINE_COLOR}
              />
            </Fragment>
          );
        }

        return continues ? (
          <Box
            key={j}
            position="absolute"
            left={`${center}px`}
            top={0}
            h="100%"
            w="1px"
            bg={LINE_COLOR}
          />
        ) : null;
      })}
    </Box>
  );
}
