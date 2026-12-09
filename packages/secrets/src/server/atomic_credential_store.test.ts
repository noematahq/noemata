import { afterEach, assert, expect, it, vi } from 'vitest';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { CoordinatorLayer } from '@noemata/cwd/file_layer/coordinator';
import { DEFAULT_FILE_STORE_AREAS, areaScope } from '@noemata/cwd/file_store/areas';
import { ALL_FILES, DRAFT_FILES, PUBLISHED_FILES } from '@noemata/cwd/file_layer';
import { createPathMatcher } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { AtomicCredentialStore } from './atomic_credential_store.ts';
import { CredentialCipher } from './credential_cipher.ts';
import { CredentialEncryptionError } from './credential_encryption_error.ts';
import {
  CredentialConflictError,
  CredentialUnavailableError,
  CredentialStorageError,
  CredentialScopeError,
} from './credential_store_errors.ts';

const controllers: AbortController[] = [];
afterEach(() => controllers.splice(0).forEach((controller) => controller.abort()));
function setup() {
  const controller = new AbortController();
  controllers.push(controller);
  const coordinator = temporaryLocalCoordinator();
  const cipher = new CredentialCipher('test', new Map([['test', 'ab'.repeat(32)]]));
  return {
    coordinator,
    cipher,
    signal: controller.signal,
    store: new AtomicCredentialStore('deployment', 'shared', coordinator, cipher),
  };
}
const reference = { path: '@frames/notifications/slack.secret.json', revision: 'r1' };

it('persists encrypted revisions, normalizes paths, and retains values through coordination sweeps', async () => {
  const { store, coordinator, cipher, signal } = setup();
  expect(await store.status(reference, signal)).toEqual({ missing: {} });
  await store.create(reference, 'private-token', signal);
  const values = await coordinator.listValues('', signal);
  expect(values.size).toBe(1);
  expect(JSON.stringify([...values])).not.toContain('private-token');
  await coordinator.sweep(0, signal);
  const reopened = new AtomicCredentialStore('deployment', 'shared', coordinator, cipher);
  expect(
    await reopened.read(
      { ...reference, path: '@frames/notifications/../notifications/slack.secret.json' },
      signal,
    ),
  ).toBe('private-token');
  const status = await reopened.status(reference, signal);
  assert('stored' in status);
  expect(status.stored.hash).toMatch(/^[a-f0-9]{64}$/);
});

it('admits one concurrent creator and never replaces an existing or deleted revision', async () => {
  const { store, coordinator, cipher, signal } = setup();
  const other = new AtomicCredentialStore('deployment', 'shared', coordinator, cipher);
  const results = await Promise.allSettled([
    store.create(reference, 'first', signal),
    other.create(reference, 'second', signal),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  const failure = results.find((result) => result.status === 'rejected');
  expect(failure?.reason).toBeInstanceOf(CredentialConflictError);
  const before = await store.status(reference, signal);
  assert('stored' in before);
  await expect(store.delete(reference, 'stale-hash', signal)).rejects.toBeInstanceOf(
    CredentialConflictError,
  );
  const deletes = await Promise.allSettled([
    store.delete(reference, before.stored.hash, signal),
    other.delete(reference, before.stored.hash, signal),
  ]);
  expect(deletes.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(await store.status(reference, signal)).toHaveProperty('deleted');
  await expect(store.read(reference, signal)).rejects.toBeInstanceOf(CredentialUnavailableError);
  await expect(store.create(reference, 'replacement', signal)).rejects.toBeInstanceOf(
    CredentialConflictError,
  );
  const tombstones = JSON.stringify([...(await coordinator.listValues('', signal))]);
  expect(tombstones).not.toContain('ciphertext');
  await store.create({ ...reference, revision: 'r2' }, 'next', signal);
  expect(await store.read({ ...reference, revision: 'r2' }, signal)).toBe('next');
});

it('rejects ciphertext copied to another revision, path, or deployment and rejects wrong keys', async () => {
  const { store, coordinator, signal } = setup();
  await store.create(reference, 'private-token', signal);
  const [[path, value]] = [...(await coordinator.listValues('', signal))];
  const wrongKey = new AtomicCredentialStore(
    'deployment',
    'shared',
    coordinator,
    new CredentialCipher('test', new Map([['test', 'cd'.repeat(32)]])),
  );
  await expect(wrongKey.read(reference, signal)).rejects.toBeInstanceOf(CredentialEncryptionError);
  for (const [key, ref, deployment] of [
    [path.replace('/r1.json', '/r2.json'), { ...reference, revision: 'r2' }, 'deployment'],
    [
      path.replace('slack.secret.json', 'github.secret.json'),
      { ...reference, path: '@frames/notifications/github.secret.json' },
      'deployment',
    ],
    [path.replace('/deployment/', '/other/'), reference, 'other'],
  ] as const) {
    await coordinator.compareAndSwap([{ key, value, expectedHash: null }], signal);
    const target = new AtomicCredentialStore(
      deployment,
      'shared',
      coordinator,
      new CredentialCipher('test', new Map([['test', 'ab'.repeat(32)]])),
    );
    await expect(target.read(ref, signal)).rejects.toBeInstanceOf(CredentialEncryptionError);
  }
});

it('does not expose records through mounted atomic areas or publication scopes', async () => {
  const { store, coordinator, signal } = setup();
  await store.create(reference, 'private-token', signal);
  const [path] = [...(await coordinator.listValues('', signal))].map(([key]) => key);
  const layers = DEFAULT_FILE_STORE_AREAS.filter((area) => area.consistency === 'atomic').map(
    (area) =>
      new CoordinatorLayer({
        id: area.id,
        coordinator,
        scope: areaScope(DEFAULT_FILE_STORE_AREAS, area),
      }),
  );
  const directory = new LayeredWorkingDirectory({
    layers,
    scope: ALL_FILES,
    contents: null,
    signal,
    onRefreshError: (error) => {
      throw error;
    },
  });
  await directory.refresh(signal);
  expect([...directory.tree.entries.keys()]).toEqual([]);
  await expect(directory.contents.read([{ path, hash: null }], signal)).rejects.toThrow();
  expect([createPathMatcher(DRAFT_FILES)(path), createPathMatcher(PUBLISHED_FILES)(path)]).toEqual([
    false,
    false,
  ]);
});

it('fails missing, local, oversized, and cancelled access without writing credentials', async () => {
  const { store, coordinator, signal } = setup();
  await expect(store.read(reference, signal)).rejects.toBeInstanceOf(CredentialUnavailableError);
  await expect(
    store.create({ ...reference, path: '@frames/.local/token.secret.json' }, 'local', signal),
  ).rejects.toBeInstanceOf(CredentialScopeError);
  await expect(store.create(reference, 'a'.repeat(64 * 1024), signal)).rejects.toBeInstanceOf(
    CredentialEncryptionError,
  );
  await expect(store.create(reference, 'private-token', AbortSignal.abort())).rejects.toThrow();
  await expect(store.status(reference, AbortSignal.abort())).rejects.toThrow();
  await expect(store.delete(reference, 'hash', AbortSignal.abort())).rejects.toThrow();
  expect(await coordinator.listValues('', signal)).toEqual(new Map());
});

it('does not propagate backend failure messages or causes', async () => {
  const { store, coordinator, signal } = setup();
  vi.spyOn(coordinator, 'readValues').mockRejectedValue(
    new Error('backend query with private-token'),
  );
  await expect(store.read(reference, signal)).rejects.toEqual(new CredentialStorageError());
  vi.spyOn(coordinator, 'compareAndSwap').mockRejectedValue(
    new Error('backend query with private-token'),
  );
  await expect(store.create(reference, 'private-token', signal)).rejects.toEqual(
    new CredentialStorageError(),
  );
});

it('reads the statuses of several revisions in one coordinator read', async () => {
  const { store, coordinator, signal } = setup();
  const deleted = { ...reference, revision: 'r2' };
  const missing = { ...reference, revision: 'r3' };
  await store.create(reference, 'first', signal);
  await store.create(deleted, 'second', signal);
  const stored = await store.status(deleted, signal);
  assert('stored' in stored);
  await store.delete(deleted, stored.stored.hash, signal);
  const reads = vi.spyOn(coordinator, 'readValues');
  const statuses = await store.statuses([missing, reference, deleted], signal);
  expect({
    statuses: statuses.map((status) => Object.keys(status)[0]),
    reads: reads.mock.calls.length,
  }).toEqual({ statuses: ['missing', 'stored', 'deleted'], reads: 1 });
});
