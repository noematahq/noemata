import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { AtomicCredentialStore } from '@noemata/secrets/server/atomic_credential_store.ts';
import { ProjectDB } from '../project/db/project_db.ts';
import { writeNoemataConfig } from '../services/noemata/write_config.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { projectCredentialClient } from '../secret/read_credential_statuses.ts';
import { withSecretStore } from '../secret/with_secret_store.ts';
import { createCredentialAvailabilityChecker } from './credential_availability.ts';

let coordinator: Coordinator;
vi.mock('../project/deployment/with_project_deployment.ts', () => ({
  withProjectDeployment: vi.fn(
    async (_options: unknown, fn: (deployment: { coordinator: Coordinator }) => Promise<unknown>) =>
      fn({ coordinator }),
  ),
}));
let db: ProjectDB;
let root: string;
let lifetime: AbortController;
beforeEach(async () => {
  vi.clearAllMocks();
  root = await mkdtemp(join(tmpdir(), 'noemata-remote-secret-'));
  lifetime = new AbortController();
  coordinator = temporaryLocalCoordinator();
  const project = {
    dir: root,
    name: 'test',
    config: { db: { clickhouse: { binary: {} } }, fs: { remote: { disk: true } } },
    local: {},
    worktreeName: null,
  };
  await writeNoemataConfig(getProjectPaths(project), project.config, null);
  db = new ProjectDB(project, SILENT_LOGGER);
  const config = await db.serverConfig();
  config.encryption.credential_key = 'ab'.repeat(32);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  lifetime.abort();
  await db.close();
  await rm(root, { recursive: true, force: true });
});

it.each(['@frames/token.secret.json', '@frames/.local/token.secret.json'])(
  'checks stored, missing, and deleted revisions: %s',
  async (path) => {
    const check = createCredentialAvailabilityChecker(projectCredentialClient(db));
    const ref = { path, revision: 'r1' };
    const definition = { source: { managed: { revision: ref.revision } } };
    await expect(check(path, definition, lifetime.signal)).rejects.toThrow(
      'revision "r1" is missing',
    );
    await withSecretStore(db, path, lifetime.signal, (store) =>
      store.create(ref, 'sensitive-value', lifetime.signal),
    );
    const read = vi.spyOn(AtomicCredentialStore.prototype, 'read');
    await expect(check(path, definition, lifetime.signal)).resolves.toBeUndefined();
    await expect(
      check(path, { source: { managed: { revision: 'r2' } } }, lifetime.signal),
    ).rejects.toThrow('revision "r2" is missing');
    await withSecretStore(db, path, lifetime.signal, async (store) => {
      const status = await store.status(ref, lifetime.signal);
      if ('stored' in status) {
        await store.delete(ref, status.stored.hash, lifetime.signal);
      }
    });
    await expect(check(path, definition, lifetime.signal)).rejects.toThrow(
      'revision "r1" is deleted',
    );
    expect(read).not.toHaveBeenCalled();
  },
);
it('checks environment access without returning values', async () => {
  const definition = { source: { env: { name: 'NOEMATA_SECRET_TEST' } } };
  await expect(
    createCredentialAvailabilityChecker(projectCredentialClient(db))(
      '@frames/test.secret.json',
      definition,
      lifetime.signal,
    ),
  ).rejects.toThrow('disabled');
  // A command opens its secret environment once and reads the process values then,
  // so each grant and process value takes a new command.
  const checkWith = async (value: string) => {
    vi.stubEnv('NOEMATA_SECRET_TEST', value);
    const granted = new ProjectDB(db.project, SILENT_LOGGER);
    onTestFinished(() => granted.close());
    (await granted.serverConfig()).secrets = { env: {} };
    return createCredentialAvailabilityChecker(projectCredentialClient(granted));
  };
  await expect(
    (await checkWith(''))('@frames/test.secret.json', definition, lifetime.signal),
  ).rejects.toThrow('nonempty');
  const check = await checkWith('sensitive-value');
  await expect(
    check('@frames/test.secret.json', definition, lifetime.signal),
  ).resolves.toBeUndefined();
  await expect(
    check('@frames/test.secret.json', { source: { env: { name: 'PATH' } } }, lifetime.signal),
  ).rejects.toThrow('permitted');
});
it('preserves cancellation', async () => {
  lifetime.abort();
  await expect(
    createCredentialAvailabilityChecker(projectCredentialClient(db))(
      '@frames/test.secret.json',
      { source: { managed: { revision: 'r1' } } },
      lifetime.signal,
    ),
  ).rejects.toBe(lifetime.signal.reason);
});
it('reports a storage failure without exposing backend details', async () => {
  const { withProjectDeployment } =
    await import('../project/deployment/with_project_deployment.ts');
  vi.mocked(withProjectDeployment).mockRejectedValueOnce(new Error('backend detail'));
  const failure = createCredentialAvailabilityChecker(projectCredentialClient(db))(
    '@frames/test.secret.json',
    { source: { managed: { revision: 'r1' } } },
    lifetime.signal,
  );
  await expect(failure).rejects.toThrow('store could not be checked');
  await expect(failure).rejects.not.toThrow('backend detail');
});

it('checks remote metadata without the credential key', async () => {
  const path = '@frames/token.secret.json';
  const definition = { source: { managed: { revision: 'r1' } } };
  await withSecretStore(db, path, lifetime.signal, (store) =>
    store.create({ path, revision: 'r1' }, 'sensitive-value', lifetime.signal),
  );
  (await db.serverConfig()).encryption.credential_key = null;
  await expect(
    createCredentialAvailabilityChecker(projectCredentialClient(db))(
      path,
      definition,
      lifetime.signal,
    ),
  ).resolves.toBeUndefined();
});
