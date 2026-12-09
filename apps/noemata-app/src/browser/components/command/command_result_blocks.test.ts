import { describe, expect, it } from 'vitest';
import { buildResultBlocks, flattenBlocks, type ResultBlock } from './command_result_blocks.ts';
import type { Command } from './command_types.ts';

function command(id: string, group?: string): Command {
  return { id, label: id, href: `/${id}`, group };
}

/** Renders blocks as compact strings: rows joined by `+`, `more(N)` for a more row. */
function serialize(blocks: ResultBlock[]): string[] {
  return blocks.map((block) =>
    block.rows
      .map((row) => (row.kind === 'command' ? row.command.id : `more(${row.hiddenCount})`))
      .join(' + '),
  );
}

const none = new Set<string>();

describe('buildResultBlocks', () => {
  it('renders ungrouped commands as single-row blocks', () => {
    const blocks = buildResultBlocks([command('a'), command('b')], none, 20);
    expect(serialize(blocks)).toEqual(['a', 'b']);
  });

  it('collapses a long group to the limit plus a more row', () => {
    const commands = ['a', 'b', 'c', 'd', 'e'].map((id) => command(id, 'g'));
    expect(serialize(buildResultBlocks(commands, none, 20))).toEqual(['a + b + c + more(2)']);
  });

  it('shows a group of exactly limit + 1 in full — "1 more…" would save nothing', () => {
    const commands = ['a', 'b', 'c', 'd'].map((id) => command(id, 'g'));
    expect(serialize(buildResultBlocks(commands, none, 20))).toEqual(['a + b + c + d']);
  });

  it('expands a group listed in `expanded`', () => {
    const commands = ['a', 'b', 'c', 'd', 'e'].map((id) => command(id, 'g'));
    expect(serialize(buildResultBlocks(commands, new Set(['g']), 20))).toEqual([
      'a + b + c + d + e',
    ]);
  });

  it('keeps groups separate across an ungrouped command and between group ids', () => {
    const commands = [
      command('direct'),
      command('a1', 'a'),
      command('a2', 'a'),
      command('b1', 'b'),
    ];
    expect(serialize(buildResultBlocks(commands, none, 20))).toEqual(['direct', 'a1 + a2', 'b1']);
  });

  it('stops once the collapsed row count reaches maxRows', () => {
    const commands = [
      ...['a1', 'a2', 'a3', 'a4', 'a5'].map((id) => command(id, 'a')),
      command('direct'),
      command('dropped'),
    ];
    // Collapsed group = 4 rows (3 + more), so the direct command lands on the
    // fifth and final row and the last command is cut.
    expect(serialize(buildResultBlocks(commands, none, 5))).toEqual([
      'a1 + a2 + a3 + more(2)',
      'direct',
    ]);
  });

  it('lets an expanded group exceed maxRows instead of evicting later blocks', () => {
    const commands = [
      ...['a1', 'a2', 'a3', 'a4', 'a5'].map((id) => command(id, 'a')),
      command('direct'),
    ];
    const blocks = buildResultBlocks(commands, new Set(['a']), 5);
    expect(serialize(blocks)).toEqual(['a1 + a2 + a3 + a4 + a5', 'direct']);
    expect(flattenBlocks(blocks)).toHaveLength(6);
  });
});
