import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';

vi.mock('./config_wizard.ts', () => ({
  runConfigWizard: vi.fn(),
}));

vi.mock('./noninteractive_config.ts', () => ({
  applyNonInteractiveConfig: vi.fn(),
}));

import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ResolvedProject } from '../project/resolve_project.ts';
import { runConfigWizard } from './config_wizard.ts';
import { applyNonInteractiveConfig } from './noninteractive_config.ts';
import { assertConfigurable, configureProject, resolveTlsFlag } from './configure.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

const project: Project = { dir: '/p', name: 'p', config: {}, local: {}, worktreeName: null };
/** An already-existing project: nothing to bring into being. */
const existing: ResolvedProject = { project, create: null };
/** A project setup proposed but has not written yet. */
function proposed(): ResolvedProject {
  return { project, create: vi.fn(async () => {}) };
}
const logger = {
  info: vi.fn(),
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

beforeEach(() => {
  vi.clearAllMocks();
  (runConfigWizard as Mock).mockResolvedValue(project);
  (applyNonInteractiveConfig as Mock).mockResolvedValue(project);
});

describe('assertConfigurable', () => {
  it('passes when interactive', () => {
    expect(() => assertConfigurable(true, false)).not.toThrow();
  });

  it('passes when --yes', () => {
    expect(() => assertConfigurable(false, true)).not.toThrow();
  });

  it('throws a graceful exit when neither a TTY nor --yes is available', () => {
    expect(() => assertConfigurable(false, false)).toThrow(GracefulExitError);
  });
});

describe('resolveTlsFlag', () => {
  it('returns undefined when --tls is not passed', () => {
    expect(resolveTlsFlag(undefined, true)).toBeUndefined();
  });

  it('returns the backend for a valid value with --yes', () => {
    expect(resolveTlsFlag('mkcert', true)).toBe('mkcert');
    expect(resolveTlsFlag('self-signed', true)).toBe('self-signed');
    expect(resolveTlsFlag('none', true)).toBe('none');
  });

  it('rejects an invalid value', () => {
    expect(() => resolveTlsFlag('https', true)).toThrow(GracefulExitError);
  });

  it('rejects --tls without --yes', () => {
    expect(() => resolveTlsFlag('mkcert', false)).toThrow(GracefulExitError);
  });
});

describe('configureProject', () => {
  /** The full-install defaults (`--no-*` flags off), plus the default validate mode. */
  const installOn = {
    skills: true,
    externalEdits: true,
    checks: 'validate',
    shiftPorts: false,
  } as const;

  it('writes non-interactive config (forwarding --tls / install flags) when --yes is set', async () => {
    await configureProject(existing, {
      signal: lifetime.signal,
      interactive: false,
      yes: true,
      tls: 'mkcert',
      ...installOn,
      logger,
    });

    expect(applyNonInteractiveConfig).toHaveBeenCalledWith(
      project,
      {
        tls: 'mkcert',
        checks: 'validate',
        signal: lifetime.signal,
        skills: true,
        externalEdits: true,
      },
      logger,
    );
    expect(runConfigWizard).not.toHaveBeenCalled();
  });

  it('forwards --no-skills / --no-external-edits to the non-interactive path', async () => {
    await configureProject(existing, {
      signal: lifetime.signal,
      interactive: false,
      yes: true,
      skills: false,
      externalEdits: false,
      checks: 'validate',
      shiftPorts: false,
      logger,
    });

    expect(applyNonInteractiveConfig).toHaveBeenCalledWith(
      project,
      expect.objectContaining({
        skills: false,
        externalEdits: false,
      }),
      logger,
    );
  });

  it('runs the wizard interactively when no --yes', async () => {
    await configureProject(existing, {
      interactive: true,
      yes: false,
      ...installOn,
      logger,
      signal: lifetime.signal,
    });

    expect(runConfigWizard).toHaveBeenCalled();
    expect(applyNonInteractiveConfig).not.toHaveBeenCalled();
  });

  it('forwards the install flags to the wizard', async () => {
    await configureProject(existing, {
      signal: lifetime.signal,
      interactive: true,
      yes: false,
      skills: false,
      externalEdits: false,
      checks: 'validate',
      shiftPorts: false,
      logger,
    });

    expect(runConfigWizard).toHaveBeenCalledWith(
      existing,
      expect.objectContaining({
        skills: false,
        externalEdits: false,
      }),
    );
  });

  it('forwards --shift-ports to the wizard', async () => {
    await configureProject(existing, {
      signal: lifetime.signal,
      interactive: true,
      yes: false,
      ...installOn,
      shiftPorts: true,
      logger,
    });

    expect(runConfigWizard).toHaveBeenCalledWith(
      existing,
      expect.objectContaining({ shiftPorts: true }),
    );
  });

  it('forwards intentToStart to the wizard', async () => {
    await configureProject(existing, {
      signal: lifetime.signal,
      interactive: true,
      yes: false,
      ...installOn,
      logger,
      intentToStart: true,
    });

    expect(runConfigWizard).toHaveBeenCalledWith(
      existing,
      expect.objectContaining({ intentToStart: true }),
    );
  });

  it('fails cleanly non-interactively without --yes', async () => {
    await expect(
      configureProject(existing, {
        interactive: false,
        yes: false,
        ...installOn,
        logger,
        signal: lifetime.signal,
      }),
    ).rejects.toBeInstanceOf(GracefulExitError);
    expect(runConfigWizard).not.toHaveBeenCalled();
    expect(applyNonInteractiveConfig).not.toHaveBeenCalled();
  });

  /**
   * `--yes` runs no prompts, so there is nothing left to back out of and the
   * project can be brought into existence before its config is written.
   */
  it('creates a proposed project on the --yes path', async () => {
    const resolved = proposed();

    await configureProject(resolved, {
      interactive: false,
      yes: true,
      ...installOn,
      logger,
      signal: lifetime.signal,
    });

    expect(resolved.create).toHaveBeenCalled();
  });

  /** The wizard owns that decision instead: it asks a dozen more questions. */
  it('leaves a proposed project uncreated on the wizard path', async () => {
    const resolved = proposed();

    await configureProject(resolved, {
      interactive: true,
      yes: false,
      ...installOn,
      logger,
      signal: lifetime.signal,
    });

    expect(resolved.create).not.toHaveBeenCalled();
    expect(runConfigWizard).toHaveBeenCalledWith(resolved, expect.anything());
  });

  it('creates nothing when it refuses to configure at all', async () => {
    const resolved = proposed();

    await expect(
      configureProject(resolved, {
        interactive: false,
        yes: false,
        ...installOn,
        logger,
        signal: lifetime.signal,
      }),
    ).rejects.toBeInstanceOf(GracefulExitError);
    expect(resolved.create).not.toHaveBeenCalled();
  });
});
