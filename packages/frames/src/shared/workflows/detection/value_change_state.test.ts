import { int64, utf8 } from '@uwdata/flechette';
import { expect, test } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import {
  advanceValueChange,
  VALUE_CHANGE_COLUMNS as c,
  valueChangeOutputColumns,
} from './value_change_state.ts';

function observations(values: Array<string | null>, times: number[]) {
  return Table.fromArrays(
    { host: values.map(() => 'a'), [c.value]: values, [c.time]: times },
    {
      types: { host: utf8(), [c.value]: utf8(), [c.time]: int64() },
    },
  );
}

test('seeds silently, reports reversions, holds missing values, and expires stale identities', () => {
  const controller = new AbortController();
  try {
    let prior: Table | null = null;
    const results = [];
    for (const [value, time, cutoff] of [
      ['A', 1, 0],
      ['B', 2, 0],
      [null, 3, 0],
      ['A', 4, 0],
      ['A', 5, 0],
      ['B', 8, 7],
    ] as const) {
      prior = advanceValueChange({
        prior,
        observations: observations([value], [time]),
        groupBy: ['host'],
        carried: [],
        transient: [],
        cutoffMs: cutoff,
        initializing: prior === null,
        signal: controller.signal,
      });
      results.push(prior.toRecords().map((row) => [row[c.before], row[c.value], row[c.output]]));
    }
    expect(results).toEqual([
      [['A', 'A', false]],
      [['A', 'B', true]],
      [['B', 'B', false]],
      [['B', 'A', true]],
      [['A', 'A', false]],
      [['B', 'B', false]],
    ]);
  } finally {
    controller.abort();
  }
});

test('ignores older observations and rejects conflicting observations at the same timestamp', () => {
  const controller = new AbortController();
  try {
    const prior = observations(['B'], [2]);
    const options = {
      prior,
      observations: observations(['A'], [1]),
      groupBy: ['host'],
      carried: [],
      transient: [],
      cutoffMs: 0,
      initializing: false,
      signal: controller.signal,
    };
    expect(advanceValueChange(options).toRecords()[0]).toMatchObject({
      [c.value]: 'B',
      [c.output]: false,
    });
    expect(() =>
      advanceValueChange({ ...options, observations: observations(['A'], [2]) }),
    ).toThrow('conflicting values');
  } finally {
    controller.abort();
  }
});

test('reports the prior value of an identity that carries source values', () => {
  const controller = new AbortController();
  try {
    let prior: Table | null = null;
    const befores = [];
    for (const [value, time] of [
      ['A', 1],
      ['B', 2],
      ['A', 3],
    ] as const) {
      prior = advanceValueChange({
        prior,
        observations: Table.fromArrays(
          { host: ['a'], uid: ['uid-a'], [c.value]: [value], [c.time]: [time] },
          { types: { host: utf8(), uid: utf8(), [c.value]: utf8(), [c.time]: int64() } },
        ),
        groupBy: ['host'],
        carried: ['uid'],
        transient: [],
        cutoffMs: 0,
        initializing: prior === null,
        signal: controller.signal,
      });
      befores.push(prior.toRecords().map((row) => [row[c.before], row[c.value], row.uid]));
    }
    expect(befores).toEqual([[['A', 'A', 'uid-a']], [['A', 'B', 'uid-a']], [['B', 'A', 'uid-a']]]);
  } finally {
    controller.abort();
  }
});

test('writes its columns in the order valueChangeOutputColumns lists', () => {
  const controller = new AbortController();
  try {
    const table = advanceValueChange({
      prior: null,
      observations: Table.fromArrays(
        { host: ['a'], uid: ['uid-a'], note: ['n'], [c.value]: ['A'], [c.time]: [1] },
        {
          types: {
            host: utf8(),
            uid: utf8(),
            note: utf8(),
            [c.value]: utf8(),
            [c.time]: int64(),
          },
        },
      ),
      groupBy: ['host'],
      carried: ['uid'],
      transient: ['note'],
      cutoffMs: 0,
      initializing: true,
      signal: controller.signal,
    });
    expect(table.names).toEqual(valueChangeOutputColumns(['host', 'uid'], ['note']));
  } finally {
    controller.abort();
  }
});
