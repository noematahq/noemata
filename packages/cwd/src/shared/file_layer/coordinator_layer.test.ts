import { expect, it, vi } from 'vitest';
import { CoordinatorPartialWriteError } from '@noemata/std/coordination/coordination_errors.ts';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { StaleContentError } from '../file_system/file_errors.ts';
import { hashFileContents, withHash } from '../file_system/file_hash.ts';
import { CoordinatorLayer } from './coordinator_layer.ts';

/** The lifetime of the test process; nothing aborts it. */
const signal = new AbortController().signal;

function createLayer() {
  const coordinator = temporaryLocalCoordinator();
  const layer = new CoordinatorLayer({
    id: 'atomic',
    coordinator,
    scope: { patterns: ['**'], exclude: [] },
  });
  return { coordinator, layer };
}

function create(path: string, text: string) {
  return {
    write: withHash({ path, contents: { string: text }, condition: { ifAbsent: {} } as const }),
  };
}

function outcome(result: { success: {} } | { error: Error }): string {
  return 'success' in result ? 'success' : `${result.error.name}: ${result.error.message}`;
}

it('reports each write on its own when the coordinator wrote only some keys', async () => {
  const { coordinator, layer } = createLayer();
  vi.spyOn(coordinator, 'compareAndSwap').mockRejectedValue(
    new CoordinatorPartialWriteError(new Set(['a.json']), {
      cause: new Error('connection reset'),
    }),
  );

  const results = await layer.mutate([create('a.json', '1'), create('b.json', '2')], signal);

  expect(results.map(outcome)).toEqual(['success', 'Error: connection reset']);
});

it('reports a write whose condition failed as stale content', async () => {
  const { layer } = createLayer();
  await layer.mutate([create('a.json', '1')], signal);

  const results = await layer.mutate([create('a.json', '2'), create('b.json', '2')], signal);

  expect(
    results.map((result) => ('error' in result ? StaleContentError.is(result.error) : 'success')),
  ).toEqual([true, 'success']);
});

it('throws a coordinator failure that wrote no key', async () => {
  const { coordinator, layer } = createLayer();
  vi.spyOn(coordinator, 'compareAndSwap').mockRejectedValue(new Error('connection reset'));

  await expect(layer.mutate([create('a.json', '1')], signal)).rejects.toThrow('connection reset');
});

it('lists the files of a scope with the contents of one coordinator listing', async () => {
  const { coordinator, layer } = createLayer();
  await layer.mutate(
    [create('a/1.json', 'one'), create('a/2.json', 'two'), create('b.json', 'b')],
    signal,
  );
  const listValues = vi.spyOn(coordinator, 'listValues');
  const readValues = vi.spyOn(coordinator, 'readValues');

  const files = await layer.listFiles({ patterns: ['a/**'], exclude: [] }, signal);

  expect(files).toEqual([
    { path: 'a/1.json', contents: { string: 'one' }, hash: hashFileContents({ string: 'one' }) },
    { path: 'a/2.json', contents: { string: 'two' }, hash: hashFileContents({ string: 'two' }) },
  ]);
  expect(listValues).toHaveBeenCalledTimes(1);
  expect(readValues).not.toHaveBeenCalled();
});
