import type { Command } from './command_types.ts';

/** How many rows of a collapsed group show before the trailing "N more…" row. */
const GROUP_COLLAPSE_LIMIT = 3;

/** A rendered row in the result list — a command, or a group's "N more…" row. */
export type ResultRow =
  { kind: 'command'; command: Command } | { kind: 'more'; group: string; hiddenCount: number };

/**
 * A visually contiguous block of rows: one ungrouped command, or the adjacent
 * run of commands sharing a {@link Command.group}. Blocks are separated by
 * hairlines in the list; rows within a block are not.
 */
export interface ResultBlock {
  rows: ResultRow[];
}

/**
 * Folds matched commands into the rendered block structure. Adjacent commands
 * sharing a `group` form one block; a block whose group is not in `expanded`
 * collapses to the first {@link GROUP_COLLAPSE_LIMIT} rows plus a `more` row
 * carrying the hidden count — except at exactly one over the limit, where the
 * row itself is shown ("1 more…" would occupy the same space as the result it
 * hides). Ungrouped commands are single-row blocks.
 *
 * `maxRows` caps the total *collapsed* row count: building stops once the
 * collapsed structure reaches it, so a flood of matches can't overgrow the
 * list. Expanding a group intentionally counts against nothing — revealed rows
 * only ever append within their block, never push later blocks out.
 */
export function buildResultBlocks(
  commands: Command[],
  expanded: ReadonlySet<string>,
  maxRows: number,
): ResultBlock[] {
  const blocks: ResultBlock[] = [];
  let collapsedRows = 0;
  let index = 0;

  while (index < commands.length && collapsedRows < maxRows) {
    const command = commands[index]!;
    const group = command.group;
    if (group === undefined) {
      blocks.push({ rows: [{ kind: 'command', command }] });
      collapsedRows += 1;
      index += 1;
      continue;
    }

    let end = index;
    while (end < commands.length && commands[end]!.group === group) {
      end += 1;
    }
    const run = commands.slice(index, end);
    index = end;

    const collapsible = run.length > GROUP_COLLAPSE_LIMIT + 1 && !expanded.has(group);
    const rows: ResultRow[] = (collapsible ? run.slice(0, GROUP_COLLAPSE_LIMIT) : run).map(
      (item): ResultRow => ({ kind: 'command', command: item }),
    );
    if (collapsible) {
      rows.push({ kind: 'more', group, hiddenCount: run.length - GROUP_COLLAPSE_LIMIT });
    }
    blocks.push({ rows });
    // A collapsed group costs its visible rows; an expanded one still only
    // costs its collapsed size, so expansion never evicts later blocks.
    collapsedRows += Math.min(run.length, GROUP_COLLAPSE_LIMIT + 1);
  }

  return blocks;
}

/** The flat row list across `blocks`, in render order — the keyboard-nav space. */
export function flattenBlocks(blocks: ResultBlock[]): ResultRow[] {
  return blocks.flatMap((block) => block.rows);
}

/** A row's stable identity, for React keys and `aria-activedescendant` ids. */
export function resultRowKey(row: ResultRow): string {
  return row.kind === 'command' ? row.command.id : `more:${row.group}`;
}
