import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { getProjectPaths } from '../project/project_paths.ts';
import { resolveServer } from './resolve_server.ts';

const mocks = vi.hoisted(() => ({
  buildNoemataStart: vi.fn(),
  ensureServerCertificateReported: vi.fn(),
  execa: vi.fn(),
  insecureFetch: vi.fn(),
  logError: vi.fn(),
  reportDeploymentReadiness: vi.fn(),
  resolveServerBinding: vi.fn(),
  stopByGroup: vi.fn(),
}));

vi.mock('execa', () => ({ execa: mocks.execa }));
vi.mock('@clack/prompts', () => ({
  spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
  log: { error: mocks.logError },
}));
vi.mock('../project/deployment/report_initialization.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportDeploymentReadiness: mocks.reportDeploymentReadiness,
}));
vi.mock('../services/noemata/start.ts', () => ({
  buildNoemataStart: mocks.buildNoemataStart,
}));
vi.mock('../services/noemata/ensure_certificate.ts', () => ({
  ensureServerCertificateReported: mocks.ensureServerCertificateReported,
}));
vi.mock('../services/noemata/server_binding.ts', () => ({
  resolveServerBinding: mocks.resolveServerBinding,
}));
vi.mock('../services/process/pid_helpers.ts', () => ({ stopByGroup: mocks.stopByGroup }));
vi.mock('./insecure_fetch.ts', () => ({ insecureFetch: mocks.insecureFetch }));

const logger = {
  debug: vi.fn(),
  warn: vi.fn(),
  child: vi.fn(),
  error: vi.fn(),
  fatal: vi.fn(),
  info: vi.fn(),
  trace: vi.fn(),
  isLogLevelEnabled: vi.fn(),
} satisfies Logger;

const project = {
  name: 'test',
  dir: '/project',
  config: { app: { local: { port: 3210, tls: 'none' as const } } },
  local: {},
  worktreeName: null,
};
const paths = getProjectPaths(project);
const response = { arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(0)) };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveServerBinding.mockResolvedValue({
    port: 3210,
    hostname: 'localhost',
    scheme: 'http',
    portFromProject: true,
  });
  mocks.insecureFetch.mockRejectedValueOnce(new Error('not running')).mockResolvedValue(response);
  mocks.stopByGroup.mockResolvedValue({ graceful: true });
  mocks.reportDeploymentReadiness.mockResolvedValue('ready');
});

describe('resolveServer', () => {
  it('reuses a server already answering on the mode-specific binding', async () => {
    mocks.insecureFetch.mockReset().mockResolvedValue(response);

    const server = await resolveServer({
      project,
      paths,
      dev: true,
      logger,
      signal: new AbortController().signal,
    });

    expect(server.url).toBe('http://localhost:3210');
    expect(mocks.resolveServerBinding).toHaveBeenCalledWith({
      project,
      paths,
      dev: true,
      env: process.env,
      logger,
    });
    expect(mocks.reportDeploymentReadiness).not.toHaveBeenCalled();
    expect(mocks.buildNoemataStart).not.toHaveBeenCalled();
    expect(mocks.ensureServerCertificateReported).not.toHaveBeenCalled();
    expect(mocks.execa).not.toHaveBeenCalled();
  });

  it.each(['failed', 'unreachable'] as const)(
    'exits without starting a server when the deployment readiness check reports %s',
    async (report) => {
      mocks.reportDeploymentReadiness.mockResolvedValue(report);

      const error = await resolveServer({
        project,
        paths,
        dev: true,
        logger,
        signal: new AbortController().signal,
      }).catch((caught: unknown) => caught);

      expect(error).toEqual(new GracefulExitError(1));
      expect(mocks.reportDeploymentReadiness).toHaveBeenCalledWith(project, logger, {
        consent: 'no',
      });
      expect(mocks.logError).toHaveBeenCalledWith(
        'The server cannot start until the deployment is ready. Resolve the problem above, then run `noemata screenshot` again.',
      );
      expect(mocks.buildNoemataStart).not.toHaveBeenCalled();
      expect(mocks.execa).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      dev: true,
      start: {
        command: ['pnpm', 'dev'],
        cwd: '/repo',
        env: { NOEMATA_PROJECT_DIR: '/project' },
      },
    },
    {
      dev: false,
      start: {
        command: ['node', '/app/.build/server/start.mjs', '--no-dev'],
        cwd: '/app',
        env: { NOEMATA_PROJECT_DIR: '/project' },
      },
    },
  ])('starts the $dev launch descriptor when no server is running', async ({ dev, start }) => {
    const child = {
      pid: 123,
      then: vi.fn().mockReturnThis(),
      catch: vi.fn().mockResolvedValue(undefined),
    };
    mocks.buildNoemataStart.mockReturnValue(start);
    mocks.execa.mockReturnValue(child);

    const server = await resolveServer({
      project,
      paths,
      dev,
      logger,
      signal: new AbortController().signal,
    });

    expect(mocks.resolveServerBinding).toHaveBeenCalledWith({
      project,
      paths,
      dev,
      env: process.env,
      logger,
    });
    expect(mocks.buildNoemataStart).toHaveBeenCalledWith(project, paths, {
      dev,
      logs: 'discarded',
    });
    expect(mocks.ensureServerCertificateReported).toHaveBeenCalledWith(paths, project.config, {
      interactive: false,
    });
    expect(mocks.ensureServerCertificateReported.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.execa.mock.invocationCallOrder[0],
    );
    expect(mocks.execa).toHaveBeenCalledWith(start.command[0], start.command.slice(1), {
      cwd: start.cwd,
      env: expect.objectContaining(start.env),
      stdio: 'ignore',
      detached: true,
      reject: false,
    });

    await server.stop();
    expect(mocks.stopByGroup).toHaveBeenCalledWith(123);
  });
});
