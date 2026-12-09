import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Mock } from 'vitest';

vi.mock('@noemata/app-bootstrap/run.ts', () => ({
  run: vi.fn(),
}));

vi.mock('@noemata/std/graceful_exit_error.ts', async (importOriginal) => {
  return importOriginal();
});

vi.mock('../project/resolve_project.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveProjectForSetup: vi.fn(),
}));

vi.mock('./configure.ts', () => ({
  assertConfigurable: vi.fn(),
  completeProject: vi.fn(),
  configureProject: vi.fn(),
  resolveTlsFlag: vi.fn(() => undefined),
}));

vi.mock('./register_project.ts', () => ({
  registerProject: vi.fn(),
}));

vi.mock('./install_tray_on_init.ts', () => ({
  installTrayOnInit: vi.fn(),
}));

vi.mock('../resource/confirm_adoption.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  confirmAdoption: vi.fn(async () => true),
}));

vi.mock('../project/deployment/report_initialization.ts', () => ({
  reportDeploymentInitialization: vi.fn(),
  reportDeploymentPreparation: vi.fn(),
}));

import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { TableAdoptionRequiredError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { run } from '@noemata/app-bootstrap/run.ts';
import {
  reportDeploymentInitialization,
  reportDeploymentPreparation,
} from '../project/deployment/report_initialization.ts';
import { resolveProjectForSetup } from '../project/resolve_project.ts';
import {
  assertConfigurable,
  completeProject,
  configureProject,
  resolveTlsFlag,
} from './configure.ts';
import { runConfig, runInit } from './run_init.ts';

describe('config / init commands', () => {
  const fakeProject = {
    dir: '/some/project',
    name: 'project',
    config: {},
  };
  /** What `resolveProjectForSetup` hands on: the project, and how to create it. */
  const fakeResolved = { project: fakeProject, create: null };

  function mockArgs(
    values: {
      project?: string;
      yes?: boolean;
      tls?: string;
      skills?: boolean;
      'adopt-tables'?: boolean;
    } = {},
  ) {
    (run as Mock).mockImplementation(async (cb) => {
      await cb({
        args: { values, positionals: [] },
        logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
        config: {},
      });
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockArgs();
    (resolveProjectForSetup as Mock).mockResolvedValue(fakeResolved);
    (configureProject as Mock).mockResolvedValue(fakeProject);
    (completeProject as Mock).mockResolvedValue(fakeProject);
    (reportDeploymentInitialization as Mock).mockResolvedValue('ready');
    (reportDeploymentPreparation as Mock).mockResolvedValue('ready');
  });

  it('passes --project to resolveProjectForSetup as projectDir', async () => {
    mockArgs({ project: '/some/project' });

    await runConfig();

    expect(resolveProjectForSetup).toHaveBeenCalledWith(
      expect.objectContaining({ projectDir: '/some/project' }),
    );
    expect(configureProject).toHaveBeenCalledWith(fakeResolved, expect.anything());
  });

  it('calls resolveProjectForSetup without an explicit project when none is passed', async () => {
    await runConfig();

    expect(resolveProjectForSetup).toHaveBeenCalledWith(
      expect.objectContaining({ projectDir: undefined }),
    );
    expect(configureProject).toHaveBeenCalled();
  });

  it('runs config in adopt mode', async () => {
    await runConfig();

    expect(resolveProjectForSetup).toHaveBeenCalledWith(
      expect.not.objectContaining({ init: true }),
    );
  });

  it('runs the wizard for a project init creates', async () => {
    await runInit();

    expect(resolveProjectForSetup).toHaveBeenCalledWith(expect.objectContaining({ init: true }));
    expect(configureProject).toHaveBeenCalled();
    expect(completeProject).not.toHaveBeenCalled();
  });

  it('keeps the settings of a configured project init adopts and completes the unset ones', async () => {
    const configured = { ...fakeProject, config: { db: { clickhouse: { binary: {} } } } };
    (resolveProjectForSetup as Mock).mockResolvedValue({ project: configured, create: null });

    await runInit();

    expect(completeProject).toHaveBeenCalledWith(
      { project: configured, create: null },
      expect.anything(),
    );
    expect(configureProject).not.toHaveBeenCalled();
  });

  it('uses initialization for init and preparation for config', async () => {
    await runInit();
    expect(reportDeploymentInitialization).toHaveBeenCalledWith(
      fakeProject,
      expect.anything(),
      expect.anything(),
    );
    expect(reportDeploymentPreparation).not.toHaveBeenCalled();
    vi.clearAllMocks();
    await runConfig();
    expect(reportDeploymentPreparation).toHaveBeenCalledWith(fakeProject, expect.anything());
    expect(reportDeploymentInitialization).not.toHaveBeenCalled();
  });

  it('adopts with --adopt-tables, asks in a terminal without --yes, and refuses otherwise', async () => {
    const tty = process.stdin.isTTY;
    const adoption = async (
      terminal: boolean,
      values: { yes?: boolean; 'adopt-tables'?: boolean },
    ) => {
      vi.clearAllMocks();
      process.stdin.isTTY = terminal;
      mockArgs(values);
      await runInit();
      const policy = vi.mocked(reportDeploymentInitialization).mock.calls[0]![2];
      if ('all' in policy.approval) {
        return 'all';
      }
      // A policy that may ask approves the refused table after the mocked prompt.
      return policy
        .run(async (approval) => {
          if (!('all' in approval) && approval.tables.size === 0) {
            throw new TableAdoptionRequiredError('noemata', ['default.otel_logs']);
          }
        })
        .then(
          () => 'confirm',
          () => 'none',
        );
    };
    try {
      expect({
        flag: await adoption(false, { 'adopt-tables': true }),
        terminal: await adoption(true, {}),
        yes: await adoption(true, { yes: true }),
        piped: await adoption(false, {}),
      }).toEqual({ flag: 'all', terminal: 'confirm', yes: 'none', piped: 'none' });
    } finally {
      process.stdin.isTTY = tty;
    }
  });

  it('exits non-zero when the deployment could not be initialized', async () => {
    (reportDeploymentInitialization as Mock).mockResolvedValue('failed');
    (reportDeploymentPreparation as Mock).mockResolvedValue('failed');

    await expect(runInit()).rejects.toBeInstanceOf(GracefulExitError);
    await expect(runConfig()).rejects.toBeInstanceOf(GracefulExitError);
  });

  it('leaves a ClickHouse that is not reachable yet to noemata compose up', async () => {
    (reportDeploymentInitialization as Mock).mockResolvedValue('unreachable');

    await expect(runInit()).resolves.toBeUndefined();
  });

  it('forwards --yes to configureProject', async () => {
    mockArgs({ yes: true });

    await runConfig();

    expect(configureProject).toHaveBeenCalledWith(
      fakeResolved,
      expect.objectContaining({ yes: true }),
    );
  });

  it('resolves --tls and forwards the result to configureProject', async () => {
    mockArgs({ yes: true, tls: 'mkcert' });
    (resolveTlsFlag as Mock).mockReturnValue('mkcert');

    await runConfig();

    expect(resolveTlsFlag).toHaveBeenCalledWith('mkcert', true);
    expect(configureProject).toHaveBeenCalledWith(
      fakeResolved,
      expect.objectContaining({ tls: 'mkcert' }),
    );
  });

  it('forwards --no-skills (skills: false) to configureProject', async () => {
    mockArgs({ yes: true, skills: false });

    await runConfig();

    expect(configureProject).toHaveBeenCalledWith(
      fakeResolved,
      expect.objectContaining({ skills: false }),
    );
  });

  it('checks the configuration precondition before the location prompt', async () => {
    const order: string[] = [];
    (assertConfigurable as Mock).mockImplementation(() => order.push('assert'));
    (resolveProjectForSetup as Mock).mockImplementation(async () => {
      order.push('resolve');
      return fakeResolved;
    });

    await runInit();

    expect(order).toEqual(['assert', 'resolve']);
  });

  it('propagates a precondition failure without resolving or configuring', async () => {
    (assertConfigurable as Mock).mockImplementation(() => {
      throw new GracefulExitError(1);
    });

    await expect(runInit()).rejects.toBeInstanceOf(GracefulExitError);
    expect(resolveProjectForSetup).not.toHaveBeenCalled();
    expect(configureProject).not.toHaveBeenCalled();
  });
});
