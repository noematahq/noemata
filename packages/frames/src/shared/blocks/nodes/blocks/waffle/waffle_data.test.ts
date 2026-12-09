import { describe, expect, test } from 'vitest';
import { buildWaffle, waffleColorValues } from './waffle_data.ts';

/** Compact readable projection of the cells for `.toEqual` assertions. */
function serializeCells(data: ReturnType<typeof buildWaffle>) {
  return data.cells.map((cell) => `${cell.group ?? '·'}/${cell.label}`);
}

describe('buildWaffle', () => {
  test('sorts groups by size then cells hottest-first', () => {
    const data = buildWaffle(
      [
        { pod: 'a', ns: 'small', cpu: 5 },
        { pod: 'b', ns: 'big', cpu: 1 },
        { pod: 'c', ns: 'big', cpu: 9 },
        { pod: 'd', ns: 'big', cpu: null },
        { pod: 'e', ns: 'small', cpu: 7 },
      ],
      { entity: 'pod', group: 'ns', color: 'cpu' },
    );
    expect(serializeCells(data)).toEqual(['big/c', 'big/b', 'big/d', 'small/e', 'small/a']);
    expect(data.groups).toEqual([
      { name: 'big', count: 3 },
      { name: 'small', count: 2 },
    ]);
    expect(data.totalCount).toBe(5);
    expect(data.colorKind).toBe('numeric');
  });

  test('infers categorical kind and keeps label ordering', () => {
    const data = buildWaffle(
      [
        { pod: 'b', phase: 'Running' },
        { pod: 'a', phase: 'Failed' },
        { pod: 'c', phase: null },
      ],
      { entity: 'pod', color: 'phase' },
    );
    expect(data.colorKind).toBe('categorical');
    expect(serializeCells(data)).toEqual(['·/a', '·/b', '·/c']);
    expect(data.groups).toEqual([{ name: null, count: 3 }]);
  });

  test('an all-null colour column is categorical (nothing to ramp over)', () => {
    const data = buildWaffle([{ pod: 'a', cpu: null }], { entity: 'pod', color: 'cpu' });
    expect(data.colorKind).toBe('categorical');
  });

  test('clamps fill shares and preserves null', () => {
    const data = buildWaffle(
      [
        { pod: 'a', share: 1.7 },
        { pod: 'b', share: -0.2 },
        { pod: 'c', share: 0.4 },
        { pod: 'd', share: null },
        { pod: 'e', share: 'wat' },
      ],
      { entity: 'pod', fill: 'share' },
    );
    expect(Object.fromEntries(data.cells.map((cell) => [cell.entity, cell.fillFraction]))).toEqual({
      a: 1,
      b: 0,
      c: 0.4,
      d: null,
      e: null,
    });
    // No colour column → cells sort by fill fraction descending, nulls last.
    expect(data.cells.map((cell) => cell.entity)).toEqual(['a', 'c', 'b', 'd', 'e']);
  });

  test('throws on a duplicate (group, entity) pair', () => {
    expect(() =>
      buildWaffle(
        [
          { pod: 'a', ns: 'x' },
          { pod: 'a', ns: 'x' },
        ],
        { entity: 'pod', group: 'ns' },
      ),
    ).toThrowError(/duplicate entity "a" in group "x"/);
    // The same entity in different groups is fine.
    expect(() =>
      buildWaffle(
        [
          { pod: 'a', ns: 'x' },
          { pod: 'a', ns: 'y' },
        ],
        { entity: 'pod', group: 'ns' },
      ),
    ).not.toThrow();
  });

  test('limit truncates proportionally, keeping every group represented', () => {
    const rows = [
      ...Array.from({ length: 80 }, (_, i) => ({ pod: `a${i}`, ns: 'big', cpu: 80 - i })),
      ...Array.from({ length: 18 }, (_, i) => ({ pod: `b${i}`, ns: 'mid', cpu: 18 - i })),
      { pod: 'solo', ns: 'tiny', cpu: 1 },
    ];
    const data = buildWaffle(rows, { entity: 'pod', group: 'ns', color: 'cpu', limit: 10 });
    const perGroup = new Map<string | null, number>();
    for (const cell of data.cells) {
      perGroup.set(cell.group, (perGroup.get(cell.group) ?? 0) + 1);
    }
    expect(data.cells.length).toBe(10);
    expect(data.totalCount).toBe(99);
    expect(perGroup.get('tiny')).toBe(1);
    expect(perGroup.get('big')! + perGroup.get('mid')!).toBe(9);
    expect(perGroup.get('big')!).toBeGreaterThan(perGroup.get('mid')!);
    // Groups keep their pre-truncation counts; the hottest cells stay.
    expect(data.groups).toEqual([
      { name: 'big', count: 80 },
      { name: 'mid', count: 18 },
      { name: 'tiny', count: 1 },
    ]);
    expect(data.cells[0].entity).toBe('a0');
    // Kept cells still carry their source rows for links/clicks.
    expect(data.rowsByCell.size).toBe(10);
  });

  test('label column overrides entity for display', () => {
    const data = buildWaffle(
      [
        { id: 'i-123', name: 'web-1' },
        { id: 'i-456', name: null },
      ],
      { entity: 'id', label: 'name' },
    );
    expect(data.cells.map((cell) => cell.label).sort()).toEqual(['i-456', 'web-1']);
  });
});

describe('waffleColorValues', () => {
  const categorical = buildWaffle(
    [
      { pod: 'a', ns: 'x', phase: 'Running', cpu: 1 },
      { pod: 'b', ns: 'y', phase: 'Failed', cpu: 2 },
    ],
    { entity: 'pod', group: 'ns', color: 'phase' },
  );

  test('without a colour column pools group names', () => {
    expect(waffleColorValues(categorical, false).sort()).toEqual(['x', 'y']);
  });

  test('categorical column pools its distinct values', () => {
    expect(waffleColorValues(categorical, true).sort()).toEqual(['Failed', 'Running']);
  });

  test('numeric column pools nothing', () => {
    const numeric = buildWaffle(
      [
        { pod: 'a', cpu: 1 },
        { pod: 'b', cpu: 2 },
      ],
      { entity: 'pod', color: 'cpu' },
    );
    expect(waffleColorValues(numeric, true)).toEqual([]);
  });
});
