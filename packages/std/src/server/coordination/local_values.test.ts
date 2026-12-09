import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { LocalCoordinator } from './local_coordinator.ts';
import { withLocalCoordinationDB } from './local_coordination_db.ts';

it('stores values only in SQLite and lists literal prefixes', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-values-'));
  try {
    const coordinator = new LocalCoordinator({ directory });
    await coordinator.compareAndSwap(
      ['a%_/one', 'aXX/two', 'other/three'].map((key) => ({ key, value: key, expectedHash: null })),
      null,
    );
    const settings = await withLocalCoordinationDB(directory, null, (database) => ({
      cache: database.prepare('PRAGMA cache_size').get(),
      mmap: database.prepare('PRAGMA mmap_size').get(),
      vacuum: database.prepare('PRAGMA auto_vacuum').get(),
    }));
    expect({
      files: await readdir(directory),
      values: Object.fromEntries(await coordinator.listValues('a%_/', null)),
      settings,
    }).toEqual({
      files: ['.locks'],
      values: { 'a%_/one': 'a%_/one' },
      settings: { cache: { cache_size: -128 }, mmap: { mmap_size: 0 }, vacuum: { auto_vacuum: 1 } },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('rolls back SQLite values when an operation fails', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-rollback-'));
  try {
    await expect(
      withLocalCoordinationDB(directory, null, (database) => {
        database.exec("INSERT INTO coordinator_values VALUES ('key', 'value', 'hash')");
        throw new Error('interrupted');
      }),
    ).rejects.toThrow('interrupted');
    expect(
      Object.fromEntries(await new LocalCoordinator({ directory }).listValues('', null)),
    ).toEqual({});
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
