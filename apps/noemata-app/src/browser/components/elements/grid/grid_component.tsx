import { Box, Grid } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementGrid } from '@noemata/frames/shared/blocks/nodes/blocks/grid/grid_element.ts';
import { stepCount } from '@noemata/frames/shared/blocks/nodes/blocks/steps.ts';
import { stepsLength } from '../util/steps.ts';

/**
 * Renders `@element/grid`. A grid is always fixed-height: every row is exactly
 * `rowHeight` (`autoRows`), so each cell's height follows from its row
 * span. Cells clip and let their child fill (see `GridItemComponent`); use
 * stack/row/column for content-sized layout.
 *
 * Column count is driven by a container query, not the viewport: the wrapping
 * `Box` is an `inline-size` query container and the grid reacts to *its* width
 * — 1 col, then 2 at `_containerMd`, 4 at `_containerLg`, and the authored
 * count at `_containerXl` (named conditions in `theme.ts`). Each step is
 * clamped to the authored `cols`, so it never exceeds the schema value (e.g. a
 * `cols: 2` grid tops out at 2). An element can't query itself, hence the
 * wrapper. The steps here and the per-item spans in `GridItemComponent` must
 * stay in step — an item scales its span against the same column counts.
 */
export const GridComponent: ComponentElement<ElementGrid> = (props) => {
  const { cols, collapse, gap, rowHeight, children } = props;
  return (
    <Box containerType="inline-size" width="full">
      <Grid
        css={
          collapse
            ? {
                gridTemplateColumns: `repeat(${Math.min(1, cols)}, 1fr)`,
                _containerMd: {
                  gridTemplateColumns: `repeat(${Math.min(2, cols)}, 1fr)`,
                },
                _containerLg: {
                  gridTemplateColumns: `repeat(${Math.min(4, cols)}, 1fr)`,
                },
                _containerXl: {
                  gridTemplateColumns: `repeat(${cols}, 1fr)`,
                },
              }
            : { gridTemplateColumns: `repeat(${cols}, 1fr)` }
        }
        gap={gap}
        autoRows={stepsLength(stepCount(rowHeight))}
      >
        {children}
      </Grid>
    </Box>
  );
};
