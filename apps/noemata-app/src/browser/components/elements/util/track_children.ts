import { PROGRESS_TRACK_COUNT } from '@noemata/frames/shared/blocks/nodes/blocks/block_tracks.ts';
import { STALE_FRAME_ATTRIBUTE, STALE_OVERLAY_ATTRIBUTE } from '../renderer/states/slot_box.ts';

/** Marks an element that uses shared grid columns. */
export const TRACKS_ATTRIBUTE = 'data-tracks';

/** Narrowest a progress bar gets; its labels shrink and truncate first. */
export const PROGRESS_BAR_MIN_WIDTH = '1.5rem';

/**
 * Grid columns for progress labels, bars, and suffix labels. A label column
 * takes its content width when space permits and shrinks to zero when space
 * is limited.
 */
export const PROGRESS_COLUMNS = `minmax(0, max-content) minmax(${PROGRESS_BAR_MIN_WIDTH}, 2fr) minmax(0, max-content)`;

/** Returns grid styles that share columns between a container and tracked children. */
export function trackChildStyles(firstColumn: number) {
  const span = `${firstColumn} / span ${PROGRESS_TRACK_COUNT}`;
  const frame = `& > [${STALE_FRAME_ATTRIBUTE}]`;
  return {
    [`& > [${TRACKS_ATTRIBUTE}], ${frame} > [${TRACKS_ATTRIBUTE}]`]: {
      gridColumn: span,
      gridTemplateColumns: 'subgrid',
    },
    [`${frame}[${STALE_OVERLAY_ATTRIBUTE}]:has(> [${TRACKS_ATTRIBUTE}])`]: {
      display: 'grid !important',
      gridColumn: '1 / -1',
      gridTemplateColumns: 'subgrid',
    },
  } as const;
}

/** Grid-track count, filter-trigger state, and text width for a table column. */
export interface TableColumnTracks {
  tracks: number;
  /** Whether any cell in the column shows a filter trigger. */
  trigger: boolean;
  /** Width in `ch` a text column sizes to, or `null` for a block column. */
  width: number | null;
}

/** Minimum width of a text column's content, in `ch`. */
const MIN_TRACK_CH = 6;

/**
 * Width of a text cell's horizontal padding, plus the filter trigger and its
 * gap when the column is filterable. `--table-cell-padding-x` comes from the
 * table recipe's density; the trigger is a `2xs` icon button.
 */
function textCellChrome(trigger: boolean): string {
  const padding = '2 * var(--table-cell-padding-x)';
  return trigger ? `${padding} + var(--chakra-sizes-6) + var(--chakra-spacing-2xs)` : padding;
}

/**
 * Returns the grid track sizes for one displayed table column.
 *
 * Text columns use a bounded track for the calculated width and a flexible
 * track that shares remaining row space in proportion to that width.
 */
function tableColumnSizes({ tracks, trigger, width }: TableColumnTracks): string {
  if (tracks !== PROGRESS_TRACK_COUNT) {
    if (width === null) {
      // Block columns size to their content.
      return 'minmax(max-content, 1fr)';
    }
    const chrome = textCellChrome(trigger);
    const min = `calc(${Math.min(width, MIN_TRACK_CH)}ch + ${chrome})`;
    return `minmax(${min}, calc(${width}ch + ${chrome})) minmax(0, ${width}fr)`;
  }
  return trigger ? `${PROGRESS_COLUMNS} min-content` : PROGRESS_COLUMNS;
}

/** Returns the number of grid tracks a displayed table column spans. */
export function tableColumnSpan({ tracks, trigger, width }: TableColumnTracks): number {
  if (tracks !== PROGRESS_TRACK_COUNT) {
    return width === null ? 1 : 2;
  }
  return tracks + (trigger ? 1 : 0);
}

/** Returns the table's `grid-template-columns` value. */
export function tableColumnsTemplate(columns: TableColumnTracks[], hasSelector: boolean): string {
  const sizes = columns.map(tableColumnSizes);
  return (hasSelector ? [...sizes, 'min-content'] : sizes).join(' ');
}
