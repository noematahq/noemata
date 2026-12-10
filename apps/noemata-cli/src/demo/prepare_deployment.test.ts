import { beforeEach, expect, it, vi } from 'vitest';
import type { Project } from '@noemata/project-config/project_config.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { runClickHouseCompatibilityStep } from '../init/steps/db/clickhouse_compatibility_step.ts';
import { reportDeploymentReadiness } from '../project/deployment/report_initialization.ts';
import { updateProject } from '../project/project_files.ts';
import { prepareDemoDeployment } from './prepare_deployment.ts';

vi.mock('../init/steps/db/clickhouse_compatibility_step.ts', () => ({
  runClickHouseCompatibilityStep: vi.fn(),
}));
vi.mock(import('../project/deployment/report_initialization.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  reportDeploymentReadiness: vi.fn(),
}));
vi.mock(import('../project/project_files.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  updateProject: vi.fn(),
}));

const project: Project = {
  name: 'demo',
  dir: '/demo',
  worktreeName: null,
  local: {},
  config: {
    db: { clickhouse: { external: { hosts: 'http://localhost:18123' } } },
    integrations: { installed: { clickhouse: {} } },
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(reportDeploymentReadiness).mockResolvedValue('ready');
});

it.each([false, true])(
  'records compatibility before preparing the deployment with interactive=%s',
  async (interactive) => {
    const config = {
      ...project.config,
      integrations: { installed: { clickhouse: { compatibility: '26.6' } } },
    };
    vi.mocked(runClickHouseCompatibilityStep).mockResolvedValue(config);
    vi.mocked(reportDeploymentReadiness).mockImplementation(async (ready) => {
      expect(ready.config).toEqual(config);
      expect(updateProject).toHaveBeenCalledWith(ready);
      return 'ready';
    });
    expect(await prepareDemoDeployment(project, SILENT_LOGGER, interactive)).toEqual({
      ...project,
      config,
    });
    expect(vi.mocked(runClickHouseCompatibilityStep).mock.calls[0]![1]).toMatchObject({
      interactive,
    });
  },
);

it('keeps the existing project file when the compatibility step leaves it unchanged', async () => {
  vi.mocked(runClickHouseCompatibilityStep).mockResolvedValue(project.config);
  expect(await prepareDemoDeployment(project, SILENT_LOGGER, false)).toBe(project);
  expect(updateProject).not.toHaveBeenCalled();
  expect(reportDeploymentReadiness).toHaveBeenCalledWith(project, SILENT_LOGGER, {
    consent: 'yes',
  });
});
