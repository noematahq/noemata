import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClackPrompts from '@clack/prompts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import type * as DeploymentKeys from './deployment_keys.ts';

const KEY = 'ab'.repeat(32);
const CREDENTIAL = 'cd'.repeat(32);

vi.mock('./deployment_keys.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof DeploymentKeys>()),
  servesExistingDeployment: vi.fn(async () => true),
}));
vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  password: vi.fn(),
  log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

const clack = await import('@clack/prompts');
const { prepareProjectEnv } = await import('./prepare_project_env.ts');

describe('prepareProjectEnv on an existing deployment', () => {
  let project: Project;
  let lifetime: AbortController;

  beforeEach(async () => {
    vi.stubEnv('NOEMATA_ENCRYPTION_SERVER_KEY', undefined);
    vi.stubEnv('NOEMATA_ENCRYPTION_CREDENTIAL_KEY', undefined);
    lifetime = new AbortController();
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-existing-keys-'));
    project = { name: 'test', dir, config: { fs: { remote: {} } }, local: {}, worktreeName: null };
  });

  afterEach(async () => {
    lifetime.abort();
    vi.unstubAllEnvs();
    vi.mocked(clack.password).mockReset();
    await fsp.rm(project.dir, { recursive: true, force: true });
  });

  const options = (interactive: boolean) => ({
    interactive,
    logger: SILENT_LOGGER,
    signal: lifetime.signal,
  });

  it("writes the deployment's keys entered in a terminal", async () => {
    vi.mocked(clack.password).mockResolvedValueOnce(KEY).mockResolvedValueOnce(CREDENTIAL);

    await prepareProjectEnv(project, options(true));

    expect(await readEnvFile(path.join(project.dir, '.env'))).toMatchObject({
      NOEMATA_ENCRYPTION_SERVER_KEY: KEY,
      NOEMATA_ENCRYPTION_CREDENTIAL_KEY: CREDENTIAL,
    });
  });

  it('generates the server key when the answer is empty, and leaves the credential key unset', async () => {
    vi.mocked(clack.password).mockResolvedValueOnce('').mockResolvedValueOnce('');

    await prepareProjectEnv(project, options(true));

    const env = await readEnvFile(path.join(project.dir, '.env'));
    expect(env.NOEMATA_ENCRYPTION_SERVER_KEY).toMatch(/^[0-9a-f]{64}$/);
    expect(env.NOEMATA_ENCRYPTION_SERVER_KEY).not.toBe(KEY);
    expect(env.NOEMATA_ENCRYPTION_CREDENTIAL_KEY).toBeUndefined();
  });

  it('generates the server key and warns without a terminal', async () => {
    await prepareProjectEnv(project, options(false));

    expect(clack.password).not.toHaveBeenCalled();
    expect(clack.log.warn).toHaveBeenCalledOnce();
    const env = await readEnvFile(path.join(project.dir, '.env'));
    expect(env.NOEMATA_ENCRYPTION_SERVER_KEY).toMatch(/^[0-9a-f]{64}$/);
  });
});
