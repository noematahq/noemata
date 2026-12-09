import { bool, float64, int64, utf8 } from '@uwdata/flechette';
import { expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { EncodedStepValue } from '../runtime/step_value_codec.ts';
import { WorkflowYield } from '../runtime/workflow_yield.ts';
import { initializeSeen, mergeSeenSeed } from './seen_initialization.ts';

function seed(names: Array<string | null>, first: number[], last: number[]): Table {
  return Table.fromArrays(
    {
      name: names,
      first_seen: first,
      last_seen: last,
      present_count: names.map(() => 1),
      misses: names.map(() => 0),
      recorded: names.map(() => true),
      output: names.map(() => false),
    },
    {
      types: {
        name: utf8(),
        first_seen: int64(),
        last_seen: int64(),
        present_count: float64(),
        misses: float64(),
        recorded: bool(),
        output: bool(),
      },
    },
  );
}

it('merges repeated and nullable identities without advancing counters', () => {
  const controller = new AbortController();
  try {
    const result = mergeSeenSeed(
      seed(['a', null], [1, 2], [3, 4]),
      seed([null, 'a', 'b'], [3, 0, 5], [8, 6, 7]),
      ['name'],
      controller.signal,
    );
    expect(result.toRecords()).toEqual(seed(['a', null, 'b'], [0, 2, 5], [6, 8, 7]).toRecords());
  } finally {
    controller.abort();
  }
});

it('resumes a fixed seed horizon across empty and overlapping batches', async () => {
  const controller = new AbortController();
  let durable: EncodedStepValue | null = null;
  const ranges: unknown[] = [];
  const options: Parameters<typeof initializeSeen>[0] = {
    range: { start: 0, end: 25 },
    maxSourceRangeMs: 10,
    identity: 'source',
    groupBy: ['name'],
    signal: controller.signal,
    progress: {
      get: () => durable,
      persist: async (value) => {
        durable = value;
      },
    },
    query: async (range) => {
      ranges.push(range);
      return range.start === 10
        ? seed([], [], [])
        : seed(['a'], [range.start + 1], [range.end - 1]);
    },
  };
  try {
    await expect(initializeSeen(options)).rejects.toBeInstanceOf(WorkflowYield);
    await expect(initializeSeen({ ...options, maxSourceRangeMs: 100 })).rejects.toBeInstanceOf(
      WorkflowYield,
    );
    expect((await initializeSeen(options)).toRecords()).toEqual(seed(['a'], [1], [24]).toRecords());
    expect(ranges).toEqual([
      { start: 0, end: 10 },
      { start: 10, end: 20 },
      { start: 20, end: 25 },
    ]);
    await expect(initializeSeen({ ...options, identity: 'changed' })).rejects.toThrow(
      'does not match',
    );
    await expect(initializeSeen({ ...options, range: { start: 0, end: 40 } })).rejects.toThrow(
      'does not match',
    );
  } finally {
    controller.abort();
  }
});

it('does not advance progress after a query or checkpoint failure', async () => {
  const controller = new AbortController();
  let durable: EncodedStepValue | null = null;
  const options: Parameters<typeof initializeSeen>[0] = {
    range: { start: 0, end: 20 },
    maxSourceRangeMs: 10,
    identity: 'source',
    groupBy: ['name'],
    signal: controller.signal,
    progress: {
      get: () => durable,
      persist: async (value) => {
        durable = value;
      },
    },
    query: async () => {
      throw new Error('query failed');
    },
  };
  try {
    await expect(initializeSeen(options)).rejects.toThrow('query failed');
    expect(durable).toBeNull();
    await expect(
      initializeSeen({
        ...options,
        query: async () => seed([], [], []),
        progress: {
          get: () => null,
          persist: async () => {
            throw new Error('write failed');
          },
        },
      }),
    ).rejects.toThrow('write failed');
    expect(durable).toBeNull();
  } finally {
    controller.abort();
  }
});
