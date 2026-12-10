import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@clack/prompts', () => ({ log: { success: vi.fn(), warn: vi.fn() } }));
vi.mock('../project/db/detect_clickhouse_compatibility.ts', () => ({
  detectClickHouseCompatibility: vi.fn(),
}));
vi.mock(import('../project/project_files.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  updateProject: vi.fn(),
  updateProjectLocal: vi.fn(),
}));
vi.mock('./detect_agents.ts', () => ({ detectLocalAgents: vi.fn() }));
vi.mock('./apply_project_config.ts', () => ({ applyProjectConfig: vi.fn() }));

import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { detectClickHouseCompatibility } from '../project/db/detect_clickhouse_compatibility.ts';
import { updateProject } from '../project/project_files.ts';
import { detectLocalAgents } from './detect_agents.ts';
import { applyNonInteractiveConfig } from './noninteractive_config.ts';

const logger = {
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

/** An existing project on an external ClickHouse, as `noemata init --yes` finds it. */
function external(clickhouse: Record<string, unknown>): Project {
  return {
    dir: '/p',
    name: 'p',
    worktreeName: null,
    local: {},
    config: {
      db: { clickhouse: { external: { hosts: 'https://ch.test:8443' } } },
      integrations: { installed: { clickhouse } },
    },
  };
}

let lifetime: AbortController;
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(detectLocalAgents).mockResolvedValue({});
  vi.stubEnv('NOEMATA_USERNAME', 'alice');
  vi.stubEnv('NOEMATA_PASSWORD', 'from-process');
  lifetime = new AbortController();
});
afterEach(() => {
  lifetime.abort();
  vi.unstubAllEnvs();
});

const apply = (project: Project) =>
  applyNonInteractiveConfig(project, { checks: 'none', signal: lifetime.signal }, logger);

it('records detected compatibility when unset, using process environment credentials', async () => {
  vi.mocked(detectClickHouseCompatibility).mockResolvedValue({ detected: { version: '26.6' } });
  const next = await apply(external({}));
  expect(next.config.integrations?.installed?.clickhouse).toEqual({ compatibility: '26.6' });
  expect(vi.mocked(detectClickHouseCompatibility).mock.calls.map((call) => call[2])).toEqual([
    { username: 'alice', password: 'from-process' },
  ]);
  expect(vi.mocked(updateProject).mock.calls.map(([written]) => written.config)).toEqual([
    next.config,
  ]);
});

it('preserves recorded compatibility when it differs from the running release', async () => {
  vi.mocked(detectClickHouseCompatibility).mockResolvedValue({ detected: { version: '26.8' } });
  const next = await apply(external({ compatibility: '26.6' }));
  expect(next.config.integrations?.installed?.clickhouse).toEqual({ compatibility: '26.6' });
});

it('defers detection when the caller will start ClickHouse after project setup', async () => {
  vi.mocked(detectClickHouseCompatibility).mockResolvedValue({ detected: { version: '26.6' } });
  const next = await applyNonInteractiveConfig(
    external({}),
    { checks: 'none', deferClickHouseCompatibility: true, signal: lifetime.signal },
    logger,
  );
  expect(next.config.integrations?.installed?.clickhouse).toEqual({});
  expect(detectClickHouseCompatibility).not.toHaveBeenCalled();
});
