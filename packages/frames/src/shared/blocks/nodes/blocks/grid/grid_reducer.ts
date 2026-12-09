import sum from 'lodash-es/sum.js';
import type { Rows, Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type {
  ElementGrid,
  ElementGridItem,
} from '@noemata/frames/shared/blocks/nodes/blocks/grid/grid_element.ts';
import type {
  BlockGridInput,
  BlockGridItemEntry,
  BlockGridProps,
} from '@noemata/frames-schema/blocks/nodes/blocks/grid/grid_schema.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { extractWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { createBlockToElementReducer } from '../../../util/reducer_helpers.ts';

/** Default number of columns in the grid track when `cols` is omitted. */
const DEFAULT_GRID_COLS = 12;
const DEFAULT_GAP: Size = 'md';

/** Default grid row height: 26 rows. */
const DEFAULT_ROW_HEIGHT: Rows = '26r';

/**
 * Default per-item spans for items that omit `cols`/`rows`, overridable per
 * grid via `defaultCols`/`defaultRows`. Rows default to 2 (a ~192px cell at the
 * default row height) so a bare item is a usable tile rather than a thin strip.
 */
const DEFAULT_ITEM_COLS = 1;
const DEFAULT_ITEM_ROWS = 2;

function normalizeProps(props: BlockGridInput): BlockGridProps {
  if (Array.isArray(props)) {
    return { items: props };
  }
  return props;
}

/**
 * Reducer for `@block/grid`.
 *
 * Resolves expressible `cols`/`gap`/`rowHeight` (defaulting `rowHeight` so the
 * grid is always fixed-height) plus the per-item span defaults
 * `defaultCols`/`defaultRows`, then wraps each item's child in an
 * `@element/grid_item` that carries its positioning (`x`, `y`, `cols`, `rows`).
 * Items that omit `cols`/`rows` inherit the grid's defaults, so each cell is
 * left with explicit spans. The grid's `children` becomes a flat array of
 * grid-item elements, each rendered independently by the runtime.
 *
 * Every cell is a fixed height (`rows × rowHeight`); its child fills and clips
 * to that box. Children may themselves be `@block/grid`, which nests as an
 * independent fixed-height grid inside the cell. Content that should size to
 * itself belongs in a stack/row/column, not the grid.
 */
export default createBlockToElementReducer<BlockGridInput, ElementGrid>((input) => {
  const props = normalizeProps(input);

  const collapse = props.collapse ?? true;

  const [cols, gap, rowHeight, defaultCols, defaultRows] = useAsyncValue([
    useExpressionValue<number>(props.cols),
    useExpressionValue<Size>(props.gap),
    useExpressionValue<Rows>(props.row_height),
    useExpressionValue<number>(props.default_cols),
    useExpressionValue<number>(props.default_rows),
  ]);

  const itemCols = defaultCols ?? DEFAULT_ITEM_COLS;
  const itemRows = defaultRows ?? DEFAULT_ITEM_ROWS;

  // Items carry the grid's column count so each can scale its own span when the
  // container renders fewer columns than were authored. Resolved before the
  // items so both sides agree on the same number, including the fallback.
  const gridCols = useMemo(() => {
    if (cols !== undefined) {
      return cols;
    }
    const spans = props.items.map((item) => (item as BlockGridItemEntry).cols ?? itemCols);
    return Math.min(sum(spans), DEFAULT_GRID_COLS);
  }, [cols, props.items, itemCols]);

  const children = useMemo<ElementGridItem[]>(() => {
    const result: ElementGridItem[] = [];
    for (const item of props.items) {
      const {
        x,
        y,
        cols: spanCols,
        rows: spanRows,
        ...rest
      } = item as BlockGridItemEntry & Record<string, unknown>;
      const entry = extractWithBlock(rest);
      if (!entry) {
        continue;
      }
      result.push({
        '@element/grid_item': {
          ...(x !== undefined && { x }),
          ...(y !== undefined && { y }),
          cols: spanCols ?? itemCols,
          rows: spanRows ?? itemRows,
          gridCols,
          collapse,
          children: {
            [entry.type]: entry.value,
          } as ElementGridItem['@element/grid_item']['children'],
        },
      });
    }
    return result;
  }, [props.items, itemCols, itemRows, gridCols, collapse]);

  return {
    '@element/grid': {
      cols: gridCols,
      collapse,
      gap: gap ?? DEFAULT_GAP,
      rowHeight: rowHeight ?? DEFAULT_ROW_HEIGHT,
      children,
    },
  };
});
