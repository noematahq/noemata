import { mkdir, mkdtemp, readFile, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DiskLayer } from '@noemata/cwd/host/disk_layer';
import { ALL_FILES } from '@noemata/cwd/file_layer';
import { createLocalAreaStorage } from '@noemata/deployment/storage/local_area_storage.ts';
import { CredentialEncryptionError } from '@noemata/secrets/server/credential_encryption_error.ts';
import { CredentialScopeError } from '@noemata/secrets/server/credential_store_errors.ts';
import { createLocalCredentialStores } from '@noemata/deployment/secrets/create_local_credential_stores.ts';
import { LocalCredentialKeyError } from '@noemata/deployment/secrets/local_credential_key_error.ts';
import { createSecretCapability } from '@noemata/deployment/secrets/create_secret_capability.ts';

let projectDir: string;
let controller: AbortController;
beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), 'noemata-local-credentials-'));
  controller = new AbortController();
});
afterEach(async () => {
  controller.abort();
  await rm(projectDir, { recursive: true, force: true });
});
const reference = { path: '@frames/.local/slack.secret.json', revision: 'r1' };
const keyPath = '.data/credentials/team.key';
const options = () => ({ projectDir, deployment: 'team' });

it('provisions one protected key concurrently and reopens persisted credentials', async () => {
  const stores = await Promise.all(
    Array.from({ length: 12 }, () => createLocalCredentialStores(options(), controller.signal)),
  );
  await stores[0].local.create(reference, 'local-token', controller.signal);
  expect(
    await Promise.all(stores.map((store) => store.local.read(reference, controller.signal))),
  ).toEqual(Array(12).fill('local-token'));
  const reopened = await createLocalCredentialStores(options(), controller.signal);
  expect(await reopened.local.read(reference, controller.signal)).toBe('local-token');
  expect((await stat(join(projectDir, keyPath))).mode & 0o777).toBe(0o600);
  expect(await readdir(join(projectDir, '.data/credentials'))).toEqual(['team.key']);
  const { coordinator } = createLocalAreaStorage({ ...options(), areas: [] });
  expect(JSON.stringify([...(await coordinator.listValues('', controller.signal))])).not.toContain(
    'local-token',
  );
});

it('keeps keys and values scoped by project and deployment', async () => {
  const first = await createLocalCredentialStores(options(), controller.signal);
  await first.local.create(reference, 'private', controller.signal);
  const otherDeployment = await createLocalCredentialStores(
    { projectDir, deployment: 'other' },
    controller.signal,
  );
  const otherProject = await createLocalCredentialStores(
    { projectDir: join(projectDir, 'other'), deployment: 'team' },
    controller.signal,
  );
  expect(
    await Promise.all(
      [otherDeployment, otherProject].map((store) =>
        store.local.status(reference, controller.signal),
      ),
    ),
  ).toEqual([{ missing: {} }, { missing: {} }]);
  const keys = await Promise.all(
    [keyPath, '.data/credentials/other.key', 'other/.data/credentials/team.key'].map((path) =>
      readFile(join(projectDir, path), 'utf8'),
    ),
  );
  expect(new Set(keys).size).toBe(3);
});

it.each([false, true])('refuses to replace a lost key (tombstoned: %s)', async (deleted) => {
  const store = await createLocalCredentialStores(options(), controller.signal);
  await store.local.create(reference, 'private', controller.signal);
  const status = await store.local.status(reference, controller.signal);
  if (!('stored' in status)) {
    throw new Error('Expected stored credential');
  }
  if (deleted) {
    await store.local.delete(reference, status.stored.hash, controller.signal);
  }
  await unlink(join(projectDir, keyPath));
  await expect(createLocalCredentialStores(options(), controller.signal)).rejects.toBeInstanceOf(
    LocalCredentialKeyError,
  );
  expect(await readdir(join(projectDir, '.data/credentials'))).toEqual([]);
});

it('preserves invalid keys instead of silently replacing them', async () => {
  await mkdir(join(projectDir, '.data/credentials'), { recursive: true });
  await writeFile(join(projectDir, keyPath), 'malformed-key', { mode: 0o600 });
  await expect(createLocalCredentialStores(options(), controller.signal)).rejects.toBeInstanceOf(
    CredentialEncryptionError,
  );
  expect(await readFile(join(projectDir, keyPath), 'utf8')).toBe('malformed-key');
});

it('excludes key files from disk reads and listings and rejects shared paths in the local store', async () => {
  const store = await createLocalCredentialStores(options(), controller.signal);
  await store.local.create(reference, 'private', controller.signal);
  await expect(
    store.local.read({ ...reference, path: '@frames/slack.secret.json' }, controller.signal),
  ).rejects.toBeInstanceOf(CredentialScopeError);
  const disk = new DiskLayer({
    cwd: projectDir,
    changes: null,
    ignore: () => false,
    signal: controller.signal,
  });
  const listing = await disk.list(ALL_FILES, null, controller.signal);
  expect(listing).toMatchObject({ tree: { entries: new Map() } });
  expect(await disk.read([{ path: keyPath, hash: null }], controller.signal)).toEqual([
    { error: expect.any(Error) },
  ]);
});

it('routes local handles to the local store without granting shared or environment access', async () => {
  const local = await createLocalCredentialStores(options(), controller.signal);
  await local.local.create(reference, 'private', controller.signal);
  const resolver = createSecretCapability(null, null, local.local)!;
  const definition = { source: { managed: { revision: 'r1' } } };
  expect(await resolver.resolve(reference.path, definition, controller.signal)).toBe('private');
  await expect(
    resolver.resolve('@frames/slack.secret.json', definition, controller.signal),
  ).rejects.toMatchObject({ reason: 'unsupported_source' });
});

it('does not initialize storage after cancellation', async () => {
  controller.abort();
  await expect(createLocalCredentialStores(options(), controller.signal)).rejects.toThrow();
  expect(await readdir(projectDir)).toEqual([]);
});

it('persists both path scopes with one project key and resolves them independently', async () => {
  const stores = await createLocalCredentialStores(options(), controller.signal);
  const sharedReference = { ...reference, path: '@frames/slack.secret.json' };
  await Promise.all([
    stores.local.create(reference, 'personal-token', controller.signal),
    stores.shared.create(sharedReference, 'project-token', controller.signal),
  ]);
  const reopened = await createLocalCredentialStores(options(), controller.signal);
  const resolver = createSecretCapability(null, reopened.shared, reopened.local)!;
  const definition = { source: { managed: { revision: 'r1' } } };
  expect(
    await Promise.all(
      [reference, sharedReference].map(({ path }) =>
        resolver.resolve(path, definition, controller.signal),
      ),
    ),
  ).toEqual(['personal-token', 'project-token']);
  expect(await readdir(join(projectDir, '.data/credentials'))).toEqual(['team.key']);
});

it('refuses to replace a missing key when only non-local credential records exist', async () => {
  const stores = await createLocalCredentialStores(options(), controller.signal);
  await stores.shared.create(
    { ...reference, path: '@frames/slack.secret.json' },
    'private',
    controller.signal,
  );
  await unlink(join(projectDir, keyPath));
  await expect(createLocalCredentialStores(options(), controller.signal)).rejects.toBeInstanceOf(
    LocalCredentialKeyError,
  );
});
