import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import { withLocalCoordinationDB } from './local_coordination_db.ts';

it('retries a commit blocked by a reader without repeating the operation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-commit-'));
  await withLocalCoordinationDB(directory, null, (database) => {
    database.exec('CREATE TABLE entries (value TEXT)');
  });
  const reader = new DatabaseSync(join(directory, '.locks/coordination.sqlite'));
  try {
    reader.exec('BEGIN; SELECT * FROM entries');
    const entered = Promise.withResolvers<void>();
    const operation = vi.fn((database: DatabaseSync) => {
      database.exec("INSERT INTO entries VALUES ('committed')");
      entered.resolve();
    });
    let state = 'pending';
    const result = withLocalCoordinationDB(directory, AbortSignal.timeout(1000), operation).then(
      () => {
        state = 'committed';
      },
      (error: unknown) => {
        state = String(error);
      },
    );
    await entered.promise;
    await setTimeout(30);
    expect(state).toBe('pending');
    reader.exec('COMMIT');
    await result;
    expect({
      state,
      calls: operation.mock.calls.length,
      rows: reader.prepare('SELECT value FROM entries').all(),
    }).toEqual({
      state: 'committed',
      calls: 1,
      rows: [{ value: 'committed' }],
    });
  } finally {
    reader.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it('retries connection configuration while another process owns an exclusive lock', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'local-configure-'));
  await withLocalCoordinationDB(directory, null, () => {});
  const writer = new DatabaseSync(join(directory, '.locks/coordination.sqlite'));
  try {
    writer.exec('BEGIN EXCLUSIVE');
    await expect(
      withLocalCoordinationDB(directory, AbortSignal.timeout(30), () => {}),
    ).rejects.toThrow();
    let completed = false;
    const result = withLocalCoordinationDB(directory, AbortSignal.timeout(1000), () => {
      completed = true;
    });
    await setTimeout(30);
    expect(completed).toBe(false);
    writer.exec('COMMIT');
    await result;
    expect(completed).toBe(true);
  } finally {
    writer.close();
    await rm(directory, { recursive: true, force: true });
  }
});
