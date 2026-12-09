import { describe, expect, it } from 'vitest';
import { compareOperandSwaps, useOperandTables } from '../../testing/definition_key_operands.ts';

// Checks whether `plus`, `multiply`, `and`, and `or` return the same values in ClickHouse with their operands swapped.

const tables = useOperandTables();

describe('definition keys on ClickHouse', () => {
  it('swaps the operands of an arithmetic or logical operator only where both orders return the same rows', async () => {
    const swaps = await compareOperandSwaps(tables, ['plus', 'multiply', 'and', 'or']);
    expect(swaps.compared).toBeGreaterThan(0);
    // Swapped forms return the same rows when both succeed, and no pair throws in one order only.
    expect(swaps.sharedRowDifferences).toEqual([]);
    expect(swaps.rowDifferences).toEqual([]);
    expect(swaps.sharedOneThrows).toEqual(new Set());
    // Operators whose keys preserve operand order can return different rows when swapped.
    expect(swaps.differing).toContain('plus IntervalDay | IntervalMonth');
    expect(swaps.differing).toContain('plus INTERVAL 1 DAY | INTERVAL 1 MONTH');
  }, 300_000);
});
