import { describe, expect, test } from 'vitest';
import { field, int32, struct } from '@uwdata/flechette';
import { Table } from '@noemata/table/table.ts';
import { joinLeftTable } from '@noemata/table/ops/join_left.ts';

describe('joinLeftTable key identity', () => {
  test('a struct key never matches a string key that spells the same JSON', () => {
    // The two sides are independent columns, so a key must carry its
    // kind even at arity 1 — otherwise an object keys as its own
    // serialization and collides with the text of it.
    const left = Table.fromArrays(
      { k: [{ a: 1 }], tag: ['L'] },
      { types: { k: struct([field('a', int32())]) } },
    );
    const right = Table.fromArrays({ k: ['{"a":1}'], hit: ['R'] });
    expect([...joinLeftTable(left, right, [['k', 'k']])]).toEqual([
      { k: { a: 1 }, tag: 'L', hit: null },
    ]);
  });

  test('matching does not change when a second key pair is added', () => {
    const left = Table.fromArrays({ k: ['1'], j: ['x'], tag: ['L'] });
    const right = Table.fromArrays({ k: ['1'], j: ['x'], hit: ['R'] });
    const hits = (on: readonly (readonly [string, string])[]) =>
      joinLeftTable(left, right, on)
        .toRecords()
        .map((row) => row.hit);
    expect(hits([['k', 'k']])).toEqual(['R']);
    expect(
      hits([
        ['k', 'k'],
        ['j', 'j'],
      ]),
    ).toEqual(['R']);
  });

  test('keeps each non-finite key in its own bucket', () => {
    const left = Table.fromArrays({ k: [NaN, Infinity, -Infinity] });
    const right = Table.fromArrays({ k: [Infinity], hit: ['R'] });
    expect([...joinLeftTable(left, right, [['k', 'k']])]).toEqual([
      { k: NaN, hit: null },
      { k: Infinity, hit: 'R' },
      { k: -Infinity, hit: null },
    ]);
  });
});

describe('joinLeftTable', () => {
  test('matches by single key, fills null for misses', () => {
    const left = Table.fromArrays({ k: [1, 2, 3] });
    const right = Table.fromArrays({ k: [1, 3], v: ['a', 'c'] });
    expect([...joinLeftTable(left, right, [['k', 'k']])]).toEqual([
      { k: 1, v: 'a' },
      { k: 2, v: null },
      { k: 3, v: 'c' },
    ]);
  });

  test('null keys never match', () => {
    const left = Table.fromArrays({ k: [1, null, 2] });
    const right = Table.fromArrays({ k: [null, 1, 2], v: ['nope', 'a', 'b'] });
    const out = joinLeftTable(left, right, [['k', 'k']]);
    expect([...out]).toEqual([
      { k: 1, v: 'a' },
      { k: null, v: null },
      { k: 2, v: 'b' },
    ]);
  });

  test('multi-key join with cross-product on matches', () => {
    const left = Table.fromArrays({ a: [1, 1], b: ['x', 'y'] });
    const right = Table.fromArrays({ a: [1, 1], b: ['x', 'x'], v: ['m', 'n'] });
    const out = joinLeftTable(left, right, [
      ['a', 'a'],
      ['b', 'b'],
    ]);
    expect([...out]).toEqual([
      { a: 1, b: 'x', v: 'm' },
      { a: 1, b: 'x', v: 'n' },
      { a: 1, b: 'y', v: null },
    ]);
  });

  test('renames right-side non-key columns on collision; drops right-key duplicates', () => {
    const left = Table.fromArrays({ k: [1] });
    const right = Table.fromArrays({ k: [1], k_2: ['hi'] });
    const out = joinLeftTable(left, right, [['k', 'k']]);
    // `k` from right is dropped (USING semantics); `k_2` passes through.
    expect(out.names).toEqual(['k', 'k_2']);
  });

  test('keeps right-side join key when names differ', () => {
    const left = Table.fromArrays({ lk: [1, 2] });
    const right = Table.fromArrays({ rk: [1, 3], v: ['a', 'c'] });
    const out = joinLeftTable(left, right, [['lk', 'rk']]);
    expect(out.names).toEqual(['lk', 'rk', 'v']);
    expect([...out]).toEqual([
      { lk: 1, rk: 1, v: 'a' },
      { lk: 2, rk: null, v: null },
    ]);
  });

  test('preserves bigint extraction through matched and unmatched rows', () => {
    const left = Table.fromArrays({
      k: ['hit', 'miss'],
      left: [9007199254740993n, 9007199254740995n],
    });
    const right = Table.fromArrays({ k: ['hit'], right: [9007199254740997n] });

    expect(joinLeftTable(left, right, [['k', 'k']]).toRecords()).toEqual([
      { k: 'hit', left: 9007199254740993n, right: 9007199254740997n },
      { k: 'miss', left: 9007199254740995n, right: null },
    ]);
  });

  test('throws when no key pairs given', () => {
    const t = Table.fromArrays({ x: [1] });
    expect(() => joinLeftTable(t, t, [])).toThrow(/at least one/);
  });

  test('throws on unknown key column', () => {
    const left = Table.fromArrays({ k: [1] });
    const right = Table.fromArrays({ k: [1] });
    expect(() => joinLeftTable(left, right, [['missing', 'k']])).toThrow(/on left/);
    expect(() => joinLeftTable(left, right, [['k', 'missing']])).toThrow(/on right/);
  });
});
