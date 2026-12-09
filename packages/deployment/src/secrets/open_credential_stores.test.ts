import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { FSConfig } from '@noemata/app-config/config/app/fs_config.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { temporaryLocalCoordinator } from '@noemata/std/server/coordination/testing/temporary_local_coordinator.ts';
import { openCredentialStores } from './open_credential_stores.ts';

let projectDir: string;
let lifetime: AbortController;

beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), 'noemata-credential-stores-'));
  lifetime = new AbortController();
});
afterEach(async () => {
  lifetime.abort();
  await rm(projectDir, { recursive: true, force: true });
});

/** Opens the stores for `fs` and reports which exist and how often the coordinator was requested. */
async function open(fs: FSConfig, key: string | null) {
  let coordinators = 0;
  const stores = await openCredentialStores({
    config: {
      ...testAppSingleTenantConfig,
      fs,
      encryption: { ...testAppSingleTenantConfig.encryption, credential_key: key },
    },
    projectDir,
    coordinator: async () => {
      coordinators += 1;
      return temporaryLocalCoordinator();
    },
    signal: lifetime.signal,
  });
  return { local: stores.local !== null, shared: stores.shared !== null, coordinators };
}

it('serves both scopes from the local store files under fs.local, without a coordinator', async () => {
  expect(await open({ local: {} }, null)).toEqual({ local: true, shared: true, coordinators: 0 });
});

it('opens no local store for an fs.remote server that runs only non-local workflows', async () => {
  expect(await open({ remote: {} }, 'ab'.repeat(32))).toEqual({
    local: false,
    shared: true,
    coordinators: 1,
  });
});

it('opens no shared store under fs.remote without the credential key', async () => {
  expect(await open({ remote: { disk: true } }, null)).toEqual({
    local: true,
    shared: false,
    coordinators: 1,
  });
});
