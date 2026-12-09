import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { fileResourceLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import {
  fakeClock,
  fakeResourceSQL,
} from '@noemata/clickhouse/shared/testing/fake_resource_sql.ts';
import { resolveTenantConfig } from '@noemata/deployment/config/resolve_tenant_config.ts';
import { LocalCoordinationRequiredError } from '@noemata/deployment/client/coordination_errors.ts';
import { createDBChannels } from '@noemata/deployment/client/create_db_channels.ts';
import { checkDeploymentAtStartup } from '@noemata/deployment/storage/assert_deployment_servable.ts';
import { openStandingDeployment } from '@noemata/deployment/storage/open_standing_deployment.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { ProjectDB } from '../db/project_db.ts';
import { withProjectResources } from '../../resource/with_project_resources.ts';
import { writeNoemataConfig } from '../../services/noemata/write_config.ts';
import { getProjectPaths } from '../project_paths.ts';
import { frameJSON } from '../../testing/frame_json.ts';
import { AdoptionPolicy } from '../../resource/confirm_adoption.ts';
import { initializeDeployment } from './initialize_deployment.ts';
import { loadServerConfig } from './load_server_config.ts';
import { withProjectDeployment } from './with_project_deployment.ts';

vi.mock('../../resource/with_project_resources.ts', async (importOriginal) => {
  const actual = await importOriginal<{ withProjectResources: typeof withProjectResources }>();
  return { ...actual, withProjectResources: vi.fn(actual.withProjectResources) };
});

let dir: string;
let lifetime: AbortController;
let signal: AbortSignal;
/** A new project as `noemata init --yes` configures it: the managed binary, no authentication, `fs: local`. */
let project: Project;

beforeEach(async () => {
  lifetime = new AbortController();
  signal = lifetime.signal;
  vi.mocked(withProjectResources).mockImplementation(async ({ areaLayers, signal }, fn) =>
    fn(
      new ClickHouseResourceInstaller({
        sql: fakeResourceSQL([]),
        ledger: fileResourceLedger({ layers: areaLayers, database: 'default', signal }),
        deployment: 'noemata',
        database: 'default',
        logger: SILENT_LOGGER,
        clock: fakeClock(Date.UTC(2026, 0, 10, 12)),
        onProgress: () => {},
      }),
    ),
  );
  // The current user, whom a revision on disk is recorded under.
  vi.stubEnv('NOEMATA_USERNAME', 'jane');
  vi.stubEnv('NOEMATA_PASSWORD', '');
  // The account of the server, which reads the head outside a request.
  vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_USERNAME', 'instance');
  vi.stubEnv('NOEMATA_INSTANCE_IDENTITY_PASSWORD', '');
  dir = await mkdtemp(join(tmpdir(), 'noemata-deployment-'));
  project = {
    name: 'test',
    dir,
    config: { db: { clickhouse: { binary: {} } }, fs: { local: {} } },
    local: {},
    worktreeName: null,
  };
  await mkdir(join(dir, '@frames'), { recursive: true });
  await writeFile(join(dir, '@frames', 'a.frame.json'), frameJSON('a1'));
  await writeNoemataConfig(getProjectPaths(project), project.config, null);
});

afterEach(async () => {
  lifetime.abort();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** Returns the head revision after confirming startup logs no settings warning. */
async function serverHead(): Promise<string | null> {
  const config = await loadServerConfig(project, SILENT_LOGGER);
  const channels = createDBChannels({ config, logger: SILENT_LOGGER });
  try {
    const tenant = await resolveTenantConfig(config, 'default');
    const options = { config: tenant, projectDir: dir, channels, signal };
    const warnings: string[] = [];
    const logger = { ...SILENT_LOGGER, warn: (message: unknown) => warnings.push(String(message)) };
    await checkDeploymentAtStartup({ ...options, logger });
    expect(warnings).toEqual([]);
    const deployment = await openStandingDeployment(options);
    return await deployment.history.headID(signal);
  } finally {
    await channels.close();
  }
}

describe('withProjectDeployment on fs: local', () => {
  it('writes the head the server reads from the server config the CLI generates', async () => {
    const outcome = await initializeDeployment({
      project,
      logger: SILENT_LOGGER,
      signal,
      version: '1.2.3',
      adoption: new AdoptionPolicy(false, null),
    });
    if (!('initialized' in outcome)) {
      throw new Error('expected generation 0');
    }
    expect(await serverHead()).toBe(outcome.initialized.revision.id);
  });

  it('refuses Keeper coordination in the server config, as the server does', async () => {
    await writeFile(
      getProjectPaths(project).server.overridesFile,
      'coordination:\n  clickhouse_keeper: {}\n',
    );

    await expect(
      withProjectDeployment(
        { db: new ProjectDB(project, SILENT_LOGGER), reads: 'serving', signal },
        async () => {},
      ),
    ).rejects.toSatisfy(LocalCoordinationRequiredError.is);
    await expect(serverHead()).rejects.toSatisfy(LocalCoordinationRequiredError.is);
  });
});
