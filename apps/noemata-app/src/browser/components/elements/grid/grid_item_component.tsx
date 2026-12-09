import { GridItem } from '@chakra-ui/react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementGridItem } from '@noemata/frames/shared/blocks/nodes/blocks/grid/grid_element.ts';
import { gridItemPlacement } from './grid_item_placement.ts';

/**
 * Renders `@element/grid_item`. The cell has a fixed height (its row span × the
 * grid's `rowHeight`), so it is a `flex column` with `minH/minW: 0` and
 * `overflow: hidden`: the child gets a definite-height flex context to fill
 * (`height: 100%` resolves) and anything taller is clipped — height-filling
 * components (table, plot, …) scroll their own content instead of overflowing
 * the cell.
 *
 * Placement follows the same container-query steps the grid's template does
 * (see `grid_component.tsx`): the item's authored span is a share of the row,
 * so it scales down with the column count rather than spanning past it, and an
 * `x`/`y` pin only takes effect where the full authored template exists. A
 * `collapse: false` grid has one step, so the authored placement applies at
 * every width.
 */
export const GridItemComponent: ComponentElement<ElementGridItem> = (props) => {
  const { x, y, cols, rows, gridCols, collapse, children } = props;
  const placement = { gridCols, cols: cols ?? 1, rows: rows ?? 1, x, y };
  return (
    <GridItem
      css={
        collapse
          ? {
              ...gridItemPlacement(placement, 1),
              _containerMd: gridItemPlacement(placement, 2),
              _containerLg: gridItemPlacement(placement, 4),
              _containerXl: gridItemPlacement(placement, gridCols),
            }
          : gridItemPlacement(placement, gridCols)
      }
      display="flex"
      flexDirection="column"
      minW={0}
      minH={0}
      overflow="hidden"
    >
      {children}
    </GridItem>
  );
};
