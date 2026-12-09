import type {
  WaffleCell,
  WaffleGroup,
} from '@noemata/frames/shared/blocks/nodes/blocks/waffle/waffle_element.ts';
import type { ColorChannelKind } from '../color_scale/color_channel_kind.ts';
import { inferColorChannelKind } from '../color_scale/color_channel_kind.ts';

/** Default cap on rendered cells when the block authors no `limit`. */
const DEFAULT_WAFFLE_LIMIT = 500;

/** Column names driving the waffle's channels — the authored props, resolved to row keys. */
export interface BuildWaffleOptions {
  entity: string;
  group?: string;
  label?: string;
  color?: string;
  fill?: string;
  /** Cap on kept cells; defaults to {@link DEFAULT_WAFFLE_LIMIT}. */
  limit?: number;
}

/** The reducer-side waffle model — sorted, truncated, and ready for the element. */
export interface WaffleData {
  cells: WaffleCell[];
  groups: WaffleGroup[];
  /** Row count before the `limit` cap. */
  totalCount: number;
  colorKind: ColorChannelKind;
  /** Source rows for the kept cells, keyed by cell id — click snapshots and link contexts. */
  rowsByCell: Map<string, Record<string, unknown>>;
  /** The first kept cell row of each named group, keyed by group name — group-label snapshots and link contexts. */
  rowsByGroup: Map<string, Record<string, unknown>>;
}

/** Cell identity: the (group, entity) pair, NUL-joined so names can't collide. */
function cellId(group: string | null, entity: string): string {
  return `${group ?? ''}\u0000${entity}`;
}

/** Numeric view of a channel value for ordering; non-numbers sort as absent. */
function toNumeric(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  return null;
}

/** Clamp a `fill` share into `[0, 1]`; anything non-numeric renders solid (`null`). */
function toFillFraction(value: unknown): number | null {
  const share = toNumeric(value);
  return share === null ? null : Math.min(1, Math.max(0, share));
}

/** Descending compare on numbers-or-null, nulls last. */
function compareNumericDesc(a: number | null, b: number | null): number {
  if (a === null && b === null) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  return b - a;
}

/**
 * Allocate `limit` kept cells across groups proportionally to their sizes
 * (largest remainder), so every group stays represented on a truncated map.
 * Groups must be pre-sorted; the allocation preserves their order.
 */
function allocateLimit(groups: WaffleGroup[], limit: number): number[] {
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  if (total <= limit) {
    return groups.map((group) => group.count);
  }
  // Seed one slot per group (the first `limit` groups when there are more
  // groups than slots), so no section disappears from a truncated map.
  const kept: number[] = groups.map((_, i) => (i < limit ? 1 : 0));
  let remaining = limit - kept.reduce((sum, slots) => sum + slots, 0);
  if (remaining <= 0) {
    return kept;
  }
  // `total > limit >= kept` guarantees a positive extra pool here.
  const extras = groups.map((group, i) => group.count - kept[i]);
  const extraTotal = extras.reduce((sum, extra) => sum + extra, 0);
  const shares = extras.map((extra) => (extra * remaining) / extraTotal);
  shares.forEach((share, i) => {
    kept[i] += Math.min(extras[i], Math.floor(share));
  });
  remaining = limit - kept.reduce((sum, slots) => sum + slots, 0);
  // Largest-remainder passes; the per-group cap can leave more than one slot
  // unspent, so keep handing out until the budget is gone.
  const order = shares
    .map((share, i) => ({ i, fraction: share - Math.floor(share) }))
    .sort((a, b) => b.fraction - a.fraction || a.i - b.i);
  while (remaining > 0) {
    let progressed = false;
    for (const { i } of order) {
      if (remaining <= 0) {
        break;
      }
      if (kept[i] < groups[i].count) {
        kept[i] += 1;
        remaining -= 1;
        progressed = true;
      }
    }
    if (!progressed) {
      break;
    }
  }
  return kept;
}

/**
 * Shape one-row-per-entity records into the waffle's render model: cells with
 * their channel values, grouped into sections sorted by size (descending, ties
 * by name), cells within a section sorted hottest-first (numeric `color`
 * descending nulls-last, falling back to `fill`, then label), truncated to
 * `limit` proportionally across sections.
 *
 * Duplicate (`group`, `entity`) pairs throw — a waffle draws one cell per
 * entity, so duplicates mean the query needs an aggregate.
 */
export function buildWaffle(
  rows: Record<string, unknown>[],
  options: BuildWaffleOptions,
): WaffleData {
  const { entity, group, label, color, fill } = options;
  const limit = options.limit ?? DEFAULT_WAFFLE_LIMIT;

  const cellRows = new Map<string, Record<string, unknown>>();
  const byGroup = new Map<string | null, WaffleCell[]>();
  for (const row of rows) {
    const entityValue = row[entity];
    const entityName = entityValue === null || entityValue === undefined ? '' : String(entityValue);
    const groupValue = group === undefined ? undefined : row[group];
    const groupName = groupValue === null || groupValue === undefined ? null : String(groupValue);
    const id = cellId(groupName, entityName);
    if (cellRows.has(id)) {
      throw new Error(
        `@block/waffle: duplicate entity "${entityName}"${
          groupName !== null ? ` in group "${groupName}"` : ''
        } — aggregate rows in the query so each entity maps to one cell.`,
      );
    }
    cellRows.set(id, row);
    const labelValue = label === undefined ? undefined : row[label];
    const cell: WaffleCell = {
      id,
      entity: entityName,
      label: labelValue === null || labelValue === undefined ? entityName : String(labelValue),
      group: groupName,
      colorValue: color === undefined ? null : (row[color] ?? null),
      fillFraction: fill === undefined ? null : toFillFraction(row[fill]),
    };
    const section = byGroup.get(groupName);
    if (section) {
      section.push(cell);
    } else {
      byGroup.set(groupName, [cell]);
    }
  }

  const colorKind = inferColorChannelKind(
    color === undefined ? [] : [...cellRows.values()].map((row) => row[color]),
  );

  const compareCells = (a: WaffleCell, b: WaffleCell): number => {
    if (color !== undefined && colorKind === 'numeric') {
      const byColor = compareNumericDesc(toNumeric(a.colorValue), toNumeric(b.colorValue));
      if (byColor !== 0) {
        return byColor;
      }
    } else if (fill !== undefined) {
      const byFill = compareNumericDesc(a.fillFraction, b.fillFraction);
      if (byFill !== 0) {
        return byFill;
      }
    }
    return a.label.localeCompare(b.label);
  };

  const groups: WaffleGroup[] = [...byGroup.entries()]
    .map(([name, cells]) => ({ name, count: cells.length }))
    .sort((a, b) => b.count - a.count || (a.name ?? '').localeCompare(b.name ?? ''));

  const kept = allocateLimit(groups, limit);
  const cells: WaffleCell[] = [];
  const rowsByCell = new Map<string, Record<string, unknown>>();
  const rowsByGroup = new Map<string, Record<string, unknown>>();
  groups.forEach((groupEntry, index) => {
    const section = byGroup.get(groupEntry.name);
    if (!section) {
      return;
    }
    section.sort(compareCells);
    for (const cell of section.slice(0, kept[index])) {
      cells.push(cell);
      const row = cellRows.get(cell.id);
      if (row) {
        rowsByCell.set(cell.id, row);
        if (groupEntry.name !== null && !rowsByGroup.has(groupEntry.name)) {
          rowsByGroup.set(groupEntry.name, row);
        }
      }
    }
  });

  return {
    cells,
    groups,
    totalCount: cellRows.size,
    colorKind,
    rowsByCell,
    rowsByGroup,
  };
}

/**
 * The distinct categorical values the waffle colours by, for a shared colour
 * scale to pool — matching how the renderer colours: without a `color` column
 * the values are the group names; a numeric column publishes nothing (a
 * continuous ramp has no categories to agree on, mirroring the plot's gate).
 */
export function waffleColorValues(data: WaffleData, hasColumn: boolean): string[] {
  if (!hasColumn) {
    return data.groups.flatMap((group) => (group.name === null ? [] : [group.name]));
  }
  if (data.colorKind === 'numeric') {
    return [];
  }
  const values = new Set<string>();
  for (const cell of data.cells) {
    if (cell.colorValue !== null && cell.colorValue !== undefined) {
      values.add(String(cell.colorValue));
    }
  }
  return [...values];
}
