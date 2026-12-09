import { describe, expect, it } from 'vitest';
import {
  boolAsUInt8,
  column,
  difference,
  literal,
  permutations,
  summary,
  useOperandTables,
  type Operand,
} from '../../testing/definition_key_operands.ts';

// Checks whether IN lists and conditional functions with the same definition key return the same values in ClickHouse.

const tables = useOperandTables();

describe('definition keys on ClickHouse', () => {
  it('preserves IN-list order for tuple-valued left operands', async () => {
    const lists: readonly (readonly string[])[] = [
      ['1', '300'],
      ['0', '-1'],
      ['1', '1.5'],
      ['0', '-0.'],
      ['nan', '1'],
      ['255', '256', '-1'],
      ["'a'", "''"],
      ["'2024-01-31'", "'1970-01-01'"],
      ['1', 'NULL'],
      ['NULL', "'a'"],
      ['NULL', '0', '1'],
      ['true', '0'],
      ['[1]', '[]'],
      ['-1', '1.5'],
    ];
    const kinds = [
      'UInt8',
      'Int64',
      'Float64',
      'Decimal(9, 2)',
      'String',
      'LowCardinality(String)',
      'Date',
      'DateTime64(3)',
      'Bool',
      'IPv4',
      "Enum8('a' = 1, 'b' = 2)",
      'Nullable(UInt8)',
      'Nullable(String)',
      'LowCardinality(Nullable(String))',
      'Array(UInt8)',
      'Tuple(Int64, Float64)',
    ];
    const differing: string[] = [];
    for (const kind of kinds) {
      for (const list of lists) {
        for (const negated of [false, true]) {
          const forms = permutations(list).map(
            (order) =>
              ([v]: string[]) =>
                `${v} ${negated ? 'NOT IN' : 'IN'} (${order.join(', ')})`,
          );
          const { texts, keys, outcomes } = await tables.evaluateForms([column(kind)], forms);
          const succeeded = outcomes.filter((outcome) => 'rows' in outcome).map(summary);
          if (new Set(succeeded).size > 1) {
            differing.push(`${kind}: ${texts.join(' / ')}`);
          }
          expect(new Set(keys).size).toBe(forms.length);
        }
      }
    }
    // Only tuple-valued columns produce different results for reordered lists.
    expect(new Set(differing.map((entry) => entry.slice(0, entry.indexOf(':'))))).toEqual(
      new Set(['Tuple(Int64, Float64)']),
    );
    expect(differing).toContain('Tuple(Int64, Float64): t0.v IN (-1, 1.5) / t0.v IN (1.5, -1)');
  }, 300_000);

  it('reads ifNull as coalesce and if as multiIf', async () => {
    const values = [
      'UInt8',
      'Int64',
      'Float64',
      'Decimal(9, 2)',
      'String',
      'LowCardinality(String)',
      'Bool',
      'Date',
      'Nullable(UInt8)',
      'Nullable(Int64)',
      'Nullable(Float64)',
      'Nullable(String)',
      'LowCardinality(Nullable(String))',
      'Nullable(Bool)',
      'Array(UInt8)',
      'Tuple(UInt8, String)',
      'Dynamic',
    ].map(column);
    const literals = ['NULL', '0', '1', '-1', '1.5', "'a'", 'true', '[]'].map(literal);
    const conditions = [
      'UInt8',
      'Int64',
      'Float64',
      'Bool',
      'Nullable(UInt8)',
      'Nullable(Bool)',
      'String',
    ].map(column);
    let compared = 0;
    const check = async (
      operands: Operand[],
      forms: ((references: string[]) => string)[],
    ): Promise<void> => {
      const { keys, outcomes } = await tables.evaluateForms(operands, forms);
      compared += 1;
      expect(new Set(keys).size).toBe(1);
      // ClickHouse prints Bool results as `true` for `if` and as `1` for `multiIf`.
      expect(difference(boolAsUInt8(outcomes[0]!), boolAsUInt8(outcomes[1]!))).toBe('alike');
    };
    for (const a of [...values, ...literals]) {
      for (const b of [...values, ...literals]) {
        await check([a, b], [([x, y]) => `ifNull(${x}, ${y})`, ([x, y]) => `coalesce(${x}, ${y})`]);
      }
    }
    for (const c of [...conditions, ...literals]) {
      for (const t of [...values.slice(0, 9), ...literals.slice(0, 4)]) {
        for (const e of [...values.slice(0, 9), ...literals.slice(0, 4)]) {
          await check(
            [c, t, e],
            [([x, y, z]) => `if(${x}, ${y}, ${z})`, ([x, y, z]) => `multiIf(${x}, ${y}, ${z})`],
          );
        }
      }
    }
    expect(compared).toBeGreaterThan(0);
  }, 300_000);
});
