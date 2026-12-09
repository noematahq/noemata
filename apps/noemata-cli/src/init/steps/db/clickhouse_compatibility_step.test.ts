import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { confirm, log } from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { detectClickHouseCompatibility } from '../../../project/db/detect_clickhouse_compatibility.ts';
import { runClickHouseCompatibilityStep } from './clickhouse_compatibility_step.ts';

vi.mock('@clack/prompts', () => ({
  confirm: vi.fn(),
  log: { warn: vi.fn() },
  isCancel: (value: unknown) => typeof value === 'symbol',
  cancel: vi.fn(),
}));
vi.mock('../../../project/db/detect_clickhouse_compatibility.ts', () => ({
  detectClickHouseCompatibility: vi.fn(),
}));

const EXTERNAL = { clickhouse: { external: { hosts: 'https://ch.test:8443' } } } as const;

function project(settings: Record<string, unknown> | null, db: ProjectConfig['db'] = EXTERNAL) {
  return {
    db,
    integrations: settings === null ? {} : { installed: { clickhouse: settings, otel: {} } },
  } satisfies ProjectConfig;
}

let dir: string;
let envFile: string;

beforeEach(async () => {
  vi.resetAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'compatibility-step-'));
  envFile = join(dir, '.env');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const run = (
  config: ProjectConfig,
  pendingEnv: Record<string, string> | null = null,
  interactive = true,
) => runClickHouseCompatibilityStep(config, { envFile, pendingEnv, portOffset: 0, interactive });

describe('runClickHouseCompatibilityStep', () => {
  it('records the detected release when compatibility is unset', async () => {
    vi.mocked(detectClickHouseCompatibility).mockResolvedValue({ detected: { version: '26.6' } });
    const result = await run(project({ prometheus: false }));
    expect(result.integrations?.installed).toEqual({
      clickhouse: { prometheus: false, compatibility: '26.6' },
      otel: {},
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('uses the pending account first, then process environment values over .env', async () => {
    vi.mocked(detectClickHouseCompatibility).mockResolvedValue({ detected: { version: '26.6' } });
    await writeFile(envFile, 'NOEMATA_USERNAME=alice\nNOEMATA_PASSWORD=from-env\n');
    await run(project({}), { NOEMATA_USERNAME: 'bob', NOEMATA_PASSWORD: 'pending' });
    await run(project({}));
    vi.stubEnv('NOEMATA_USERNAME', 'carol');
    vi.stubEnv('NOEMATA_PASSWORD', 'from-process');
    await run(project({}));
    expect(vi.mocked(detectClickHouseCompatibility).mock.calls.map((call) => call[2])).toEqual([
      { username: 'bob', password: 'pending' },
      { username: 'alice', password: 'from-env' },
      { username: 'carol', password: 'from-process' },
    ]);
  });

  it('asks before replacing a different recorded release', async () => {
    vi.mocked(detectClickHouseCompatibility).mockResolvedValue({ detected: { version: '26.8' } });
    vi.mocked(confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const accepted = await run(project({ compatibility: '26.6' }));
    const declined = await run(project({ compatibility: '26.6' }));
    expect(accepted.integrations?.installed?.clickhouse).toEqual({ compatibility: '26.8' });
    expect(declined.integrations?.installed?.clickhouse).toEqual({ compatibility: '26.6' });
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('keeps a different recorded release without a terminal', async () => {
    vi.mocked(detectClickHouseCompatibility).mockResolvedValue({ detected: { version: '26.8' } });
    const config = project({ compatibility: '26.6' });
    expect(await run(config, null, false)).toBe(config);
    expect(confirm).not.toHaveBeenCalled();
    expect(vi.mocked(log.warn).mock.calls).toEqual([
      [
        'ClickHouse runs 26.8, and integrations.installed.clickhouse.compatibility is 26.6. Run `noemata config` to record the running release.',
      ],
    ]);
  });

  it('keeps a matching release without asking', async () => {
    vi.mocked(detectClickHouseCompatibility).mockResolvedValue({ detected: { version: '26.6' } });
    const config = project({ compatibility: '26.6' });
    expect(await run(config)).toBe(config);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('keeps the recorded release and warns when no version is read', async () => {
    vi.mocked(detectClickHouseCompatibility).mockResolvedValue({
      unreachable: { reason: 'connect ECONNREFUSED' },
    });
    const config = project({ compatibility: '26.6' });
    expect(await run(config)).toBe(config);
    expect(vi.mocked(log.warn).mock.calls).toEqual([
      [
        'Cannot read the ClickHouse version (connect ECONNREFUSED). integrations.installed.clickhouse.compatibility stays 26.6.',
      ],
    ]);
  });

  it('skips a managed ClickHouse and a project without the ClickHouse integration', async () => {
    const managed = project({}, { clickhouse: { binary: {} } });
    const withoutIntegration = project(null);
    expect(await run(managed)).toBe(managed);
    expect(await run(withoutIntegration)).toBe(withoutIntegration);
    expect(detectClickHouseCompatibility).not.toHaveBeenCalled();
  });
});
