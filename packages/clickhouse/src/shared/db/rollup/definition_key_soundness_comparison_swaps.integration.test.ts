import { describe, expect, it } from 'vitest';
import { compareOperandSwaps, useOperandTables } from '../../testing/definition_key_operands.ts';

// Checks whether a comparison returns the same values in ClickHouse with its operands swapped.

const tables = useOperandTables();

describe('definition keys on ClickHouse', () => {
  it('swaps the operands of a comparison only where both orders return the same rows', async () => {
    const swaps = await compareOperandSwaps(tables, [
      'equals',
      'notEquals',
      'isDistinctFrom',
      'isNotDistinctFrom',
    ]);
    expect(swaps.compared).toBeGreaterThan(0);
    // Swapped forms return the same rows when both succeed. Decimal comparisons may overflow in one order.
    expect(swaps.sharedRowDifferences).toEqual([]);
    expect(swaps.rowDifferences).toEqual([]);
    expect(swaps.sharedOneThrows).toEqual(
      new Set(['equals throws 407 DECIMAL_OVERFLOW', 'notEquals throws 407 DECIMAL_OVERFLOW']),
    );
    // Operators whose keys preserve operand order can return different rows when swapped.
    expect(swaps.differing).toContain('isNotDistinctFrom UInt8 | Nullable(Bool)');
    expect(swaps.differing).toContain('isDistinctFrom UInt8 | Nullable(Bool)');
  }, 300_000);
});
