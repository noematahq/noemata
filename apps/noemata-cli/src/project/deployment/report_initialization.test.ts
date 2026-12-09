import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as clack from '@clack/prompts';
import type * as ClackPrompts from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { fileResourceLedger } from '@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts';
import {
  fakeClock,
  fakeResourceSQL,
} from '@noemata/clickhouse/shared/testing/fake_resource_sql.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { withProjectResources } from '../../resource/with_project_resources.ts';
import { frameJSON } from '../../testing/frame_json.ts';
import { checkDeployment } from './check_deployment.ts';
import { reportDeploymentReadiness } from './report_initialization.ts';

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  log: { info: vi.fn(), warn: vi.fn(), success: vi.fn(), error: vi.fn() },
  confirm: vi.fn(),
}));

vi.mock('../../resource/with_project_resources.ts', async (importOriginal) => {
  const actual = await importOriginal<{ withProjectResources: typeof withProjectResources }>();
  return { ...actual, withProjectResources: vi.fn(actual.withProjectResources) };
});

let dir: string;
let project: Project;
let lifetime: AbortController;
let signal: AbortSignal;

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
  // Use this user when recording a revision on disk.
  vi.stubEnv('NOEMATA_USERNAME', 'jane');
  vi.stubEnv('NOEMATA_PASSWORD', '');
  dir = await mkdtemp(join(tmpdir(), 'noemata-ready-'));
  project = {
    name: 'test',
    dir,
    config: {
      fs: { local: {} },
      db: { clickhouse: { external: { hosts: 'http://localhost:8123' } } },
    },
    local: {},
    worktreeName: null,
  };
  await mkdir(join(dir, '@frames'), { recursive: true });
  await writeFile(join(dir, '@frames', 'a.frame.json'), frameJSON('a1'));
});

afterEach(async () => {
  lifetime.abort();
  vi.unstubAllEnvs();
  vi.mocked(clack.confirm).mockReset();
  vi.mocked(clack.log.error).mockReset();
  await rm(dir, { recursive: true, force: true });
});

const check = () => checkDeployment({ project, logger: SILENT_LOGGER, signal });

/** Returns whether the disk deployment has a published revision. */
const published = () => existsSync(join(dir, '.shared', 'deployment'));

describe('reportDeploymentReadiness', () => {
  it('reports the steps and publishes nothing without consent', async () => {
    expect(await check()).toEqual({ pending: { steps: [{ revision: {} }] } });

    expect(await reportDeploymentReadiness(project, SILENT_LOGGER, { consent: 'no' })).toBe(
      'failed',
    );
    expect(vi.mocked(clack.log.error).mock.calls.join('\n')).toContain(
      "- publish the first revision (generation 0) from the deployment's files\n" +
        'Run `noemata compose up --yes` to prepare deployment storage and initialize generation 0 when needed.',
    );
    expect(clack.confirm).not.toHaveBeenCalled();
    expect(published()).toBe(false);
  });

  it('initializes with consent, and then finds the deployment ready', async () => {
    expect(await reportDeploymentReadiness(project, SILENT_LOGGER, { consent: 'yes' })).toBe(
      'ready',
    );
    expect(await check()).toMatchObject({ ready: { revision: { generation: 0 } } });

    // A ready deployment needs no consent.
    expect(await reportDeploymentReadiness(project, SILENT_LOGGER, { consent: 'no' })).toBe(
      'ready',
    );
    expect(clack.confirm).not.toHaveBeenCalled();
  });

  it('reports the issues of an invalid generation 0 and publishes nothing', async () => {
    await writeFile(join(dir, '@frames', 'broken.frame.json'), '{ not json');
    expect(await reportDeploymentReadiness(project, SILENT_LOGGER, { consent: 'yes' })).toBe(
      'failed',
    );
    const errors = vi.mocked(clack.log.error).mock.calls.join('\n');
    expect(errors).toMatch(/\/@frames\/broken\.frame\.json:1:1 The file is not valid JSON/);
    expect(errors).toContain(
      '1 validation issue — nothing was published. Fix them, then repeat this command to initialize the deployment.',
    );
    expect(await check()).toEqual({ pending: { steps: [{ revision: {} }] } });
  });

  it('asks in a terminal and initializes only after confirmation', async () => {
    vi.mocked(clack.confirm).mockResolvedValueOnce(false);
    expect(await reportDeploymentReadiness(project, SILENT_LOGGER, { consent: 'ask' })).toBe(
      'failed',
    );
    expect(published()).toBe(false);
    // A local file store belongs to this checkout, so the prompt defaults to yes.
    expect(clack.confirm).toHaveBeenCalledWith(expect.objectContaining({ initialValue: true }));

    vi.mocked(clack.confirm).mockResolvedValueOnce(true);
    expect(await reportDeploymentReadiness(project, SILENT_LOGGER, { consent: 'ask' })).toBe(
      'ready',
    );
    expect(published()).toBe(true);
  });
});
