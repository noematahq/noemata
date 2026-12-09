import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { createLocalCredentialStores } from './create_local_credential_stores.ts';
import { openCredentialRecords } from './open_credential_records.ts';

let projectDir: string;
let lifetime: AbortController;

beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), 'noemata-credential-records-'));
  lifetime = new AbortController();
});
afterEach(async () => {
  lifetime.abort();
  await rm(projectDir, { recursive: true, force: true });
});

const deployment = testAppSingleTenantConfig.deployment.name;
const keyFile = () => join(projectDir, '.data', 'credentials', `${deployment}.key`);

it('reads statuses from the local records without provisioning a key file', async () => {
  const records = await openCredentialRecords({
    config: { ...testAppSingleTenantConfig, fs: { local: {} } },
    projectDir,
    coordinator: async () => {
      throw new Error('fs.local reads no shared coordinator');
    },
  });
  const reference = { path: '@frames/slack.secret.json', revision: 'r1' };
  expect(await records.shared?.statuses([reference], lifetime.signal)).toEqual([{ missing: {} }]);
  await expect(access(keyFile())).rejects.toMatchObject({ code: 'ENOENT' });

  const stores = await createLocalCredentialStores({ projectDir, deployment }, lifetime.signal);
  await stores.shared.create(reference, 'token', lifetime.signal);
  const [status] = (await records.shared?.statuses([reference], lifetime.signal)) ?? [];
  expect(status).toHaveProperty('stored');
});

it('reads shared records through the coordinator under fs.remote without the credential key', async () => {
  const records = await openCredentialRecords({
    config: {
      ...testAppSingleTenantConfig,
      fs: { remote: {} },
    },
    projectDir,
    coordinator: async () => temporaryLocalCoordinator(),
  });
  expect({ local: records.local, shared: records.shared !== null }).toEqual({
    local: null,
    shared: true,
  });
});
