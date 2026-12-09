import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { createSharedCredentialStore } from '@noemata/deployment/secrets/create_shared_credential_store.ts';
import { CredentialWriteUnavailableError } from '@noemata/secrets/server/credential_store_errors.ts';
import { ProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { writeNoemataConfig } from '../services/noemata/write_config.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { projectCredentialClient, readCredentialStatuses } from './read_credential_statuses.ts';
import { withSecretStore } from './with_secret_store.ts';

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
  lifetime.abort();
  await db.close();
  await rm(root, { recursive: true, force: true });
});
it('writes shared remote credentials using the server deployment and credential key', async () => {
  const config = await db.serverConfig();
  const ref = { path: '@frames/slack.secret.json', revision: 'r1' };
  await withSecretStore(db, ref.path, lifetime.signal, (store) =>
    store.create(ref, 'remote-token', lifetime.signal),
  );
  const runtime = createSharedCredentialStore(
    config.deployment.name,
    config.encryption.credential_key,
    coordinator,
  )!;
  expect(await runtime.read(ref, lifetime.signal)).toBe('remote-token');
  expect(withProjectDeployment).toHaveBeenCalledOnce();
});
it('uses local credentials without connecting to the remote deployment or requiring its key', async () => {
  (await db.serverConfig()).encryption.credential_key = null;
  const ref = { path: '@frames/.local/slack.secret.json', revision: 'r1' };
  await withSecretStore(db, ref.path, lifetime.signal, (store) =>
    store.create(ref, 'local-token', lifetime.signal),
  );
  expect(
    await withSecretStore(db, ref.path, lifetime.signal, (store) =>
      store.read(ref, lifetime.signal),
    ),
  ).toBe('local-token');
  expect(withProjectDeployment).not.toHaveBeenCalled();
});
it('refuses shared access without the remote key before opening a connection', async () => {
  (await db.serverConfig()).encryption.credential_key = null;
  await expect(
    withSecretStore(db, '@frames/slack.secret.json', lifetime.signal, async () => {}),
  ).rejects.toThrow('NOEMATA_ENCRYPTION_CREDENTIAL_KEY');
  expect(withProjectDeployment).not.toHaveBeenCalled();
});
it('reads shared and local statuses without the remote key', async () => {
  const shared = { path: '@frames/slack.secret.json', revision: 'r1' };
  const local = { path: '@frames/.local/slack.secret.json', revision: 'r1' };
  for (const reference of [shared, local]) {
    await withSecretStore(db, reference.path, lifetime.signal, (store) =>
      store.create(reference, 'token', lifetime.signal),
    );
  }
  (await db.serverConfig()).encryption.credential_key = null;
  expect(
    await readCredentialStatuses(
      db,
      [shared, local, { ...shared, revision: 'r2' }].map(({ path, revision }) => ({
        path,
        source: { managed: { revision } },
      })),
      lifetime.signal,
    ),
  ).toEqual(['available', 'available', 'missing']);
});
it('checks environment sources against the process when the config allows environment secrets', async () => {
  const declarations = ['NOEMATA_SECRET_SET', 'NOEMATA_SECRET_UNSET'].map((name) => ({
    path: '@frames/token.secret.json',
    source: { env: { name } },
  }));
  vi.stubEnv('NOEMATA_SECRET_SET', 'token');
  const disabled = await readCredentialStatuses(db, declarations, lifetime.signal);
  // A command opens its secret environment once, so the grant takes a new command.
  const granted = new ProjectDB(db.project, SILENT_LOGGER);
  (await granted.serverConfig()).secrets = { env: {} };
  const enabled = await readCredentialStatuses(granted, declarations, lifetime.signal);
  await granted.close();
  expect({ disabled, enabled }).toEqual({
    disabled: ['unavailable', 'unavailable'],
    enabled: ['available', 'missing'],
  });
  expect(withProjectDeployment).not.toHaveBeenCalled();
});
it('sets and deletes credentials through the project client, and needs the key for shared writes', async () => {
  const shared = { path: '@frames/slack.secret.json', source: { managed: { revision: 'r1' } } };
  const local = {
    path: '@frames/.local/slack.secret.json',
    source: { managed: { revision: 'r1' } },
  };
  const client = projectCredentialClient(db);
  await client.set(shared, 'token', lifetime.signal);
  await client.set(local, 'token', lifetime.signal);
  const stored = await client.statuses([shared, local], lifetime.signal);
  await client.delete(local, lifetime.signal);
  const keyless = new ProjectDB(db.project, SILENT_LOGGER);
  (await keyless.serverConfig()).encryption.credential_key = null;
  const keylessClient = projectCredentialClient(keyless);
  const keylessCapabilities = await keylessClient.capabilities(lifetime.signal);
  await expect(keylessClient.set(shared, 'token', lifetime.signal)).rejects.toSatisfy(
    CredentialWriteUnavailableError.is,
  );
  await keyless.close();
  expect({
    stored,
    after: await client.statuses([shared, local], lifetime.signal),
    capabilities: await client.capabilities(lifetime.signal),
    keylessCapabilities,
  }).toEqual({
    stored: ['available', 'available'],
    after: ['available', 'deleted'],
    capabilities: { managed: { local: 'write', shared: 'write' }, env: 'none' },
    keylessCapabilities: { managed: { local: 'write', shared: 'status' }, env: 'none' },
  });
});
it('opens the deployment once for the status checks and writes of one command', async () => {
  const shared = { path: '@frames/slack.secret.json', source: { managed: { revision: 'r9' } } };
  const client = projectCredentialClient(db);
  await client.statuses([shared], lifetime.signal);
  await client.set(shared, 'token', lifetime.signal);
  expect(await client.statuses([shared], lifetime.signal)).toEqual(['available']);
  expect(withProjectDeployment).toHaveBeenCalledTimes(1);
});
