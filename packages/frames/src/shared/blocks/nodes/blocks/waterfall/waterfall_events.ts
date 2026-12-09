import type { DataType } from '@uwdata/flechette';
import { readEpochMillis } from '@noemata/table/read_epoch_millis.ts';
import type { Table } from '@noemata/table/table.ts';
import type { ColorChannelKind } from '../color_scale/color_channel_kind.ts';
import { inferColorChannelKind } from '../color_scale/color_channel_kind.ts';
import type { WaterfallEvent } from './waterfall_element.ts';

/** Column names driving the waterfall's channels — the authored props, resolved to row keys. */
export interface BuildWaterfallEventsOptions {
  x1: string;
  x2: string;
  y: string;
  label: string;
  subtitle?: string;
  color?: string;
  parentId?: string;
}

export interface WaterfallEventsResult {
  events: WaterfallEvent[];
  /**
   * Row index per span id, so a click can snapshot the clicked span's full row
   * without re-reading the source.
   */
  rowIndexById: Map<string, number>;
  /** How the `color` readings scale, inferred once so the renderer agrees. */
  colorKind: ColorChannelKind;
  /**
   * Distinct `color` readings as strings — what a frame-shared colour
   * assignment pools over. Empty for a numeric channel, which ramps rather
   * than assigning per value.
   */
  colorValues: string[];
}

/** Map source rows onto the events the element renders, one per row. */
export function buildWaterfallEvents(
  table: Table,
  options: BuildWaterfallEventsOptions,
): WaterfallEventsResult {
  const { x1, x2, y, label, subtitle, color, parentId } = options;

  const types = new Map(table.fields().map((field) => [field.name, field.type]));
  const startType = types.get(x1) ?? null;
  const endType = types.get(x2) ?? null;

  const events: WaterfallEvent[] = [];
  const rowIndexById = new Map<string, number>();
  const colorReadings: unknown[] = [];

  for (const [index, row] of table.toRecords().entries()) {
    const start = spanBound(startType, 'x1', x1, row[x1], index);
    const end = spanBound(endType, 'x2', x2, row[x2], index);
    const parent = parentId ? row[parentId] : null;
    const id = String(row[y]);
    rowIndexById.set(id, index);

    const subtitleReading = subtitle === undefined ? undefined : row[subtitle];
    if (color !== undefined) {
      colorReadings.push(row[color]);
    }

    events.push({
      start,
      end,
      id,
      header: {
        label: String(row[label]),
        // Present on every span once the channel is authored, so the row height
        // follows the authoring rather than the data — a refresh whose spans
        // happen to read empty must not shrink the timeline back to one line.
        // An empty reading blanks the second line instead of printing `null`.
        ...(subtitle !== undefined && {
          subtitle:
            subtitleReading === null || subtitleReading === undefined
              ? ''
              : String(subtitleReading),
        }),
        ...(color !== undefined && { color: { value: row[color] } }),
      },
      parentId: parent ? String(parent) : null,
      duration: end - start,
    });
  }

  const colorKind = inferColorChannelKind(colorReadings);
  const colorValues =
    colorKind === 'numeric'
      ? []
      : [
          ...new Set(
            colorReadings
              .filter((value) => value !== null && value !== undefined)
              .map((value) => String(value)),
          ),
        ];

  return { events, rowIndexById, colorKind, colorValues };
}

/**
 * One end of a span, as epoch milliseconds. {@link readEpochMillis} reads the
 * cell against its column type: a 64-bit column (`toUnixTimestamp64Milli`, a
 * `UInt64` duration) holds a `bigint`, and a ClickHouse `DateTime` holds epoch
 * seconds. An unreadable bound names its channel, column and row, so the author
 * can see which projection produced it.
 */
function spanBound(
  type: DataType | null,
  channel: 'x1' | 'x2',
  column: string,
  value: unknown,
  row: number,
): number {
  try {
    return readEpochMillis(type, value);
  } catch (error) {
    throw new TypeError(
      `@block/waterfall: ${channel} (${column}) at row ${row} is unreadable: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
