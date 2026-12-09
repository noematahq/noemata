import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';
import {
  PROJECT_APP_TLS_VALUES,
  type ProjectAppTLS,
} from '@noemata/project-config/app/app_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ResolvedProject } from '../project/resolve_project.ts';
import type { InstallChecks } from '../integrations/install_checks.ts';
import { runConfigWizard } from './config_wizard.ts';
import { applyNonInteractiveConfig } from './noninteractive_config.ts';
import { applyProjectConfig } from './apply_project_config.ts';
import type { InstallOptions } from './install_options.ts';

export interface ConfigureProjectOptions extends InstallOptions {
  /** Whether a TTY is attached (typically `process.stdin.isTTY`). */
  interactive: boolean;
  /** `--yes`: accept the default settings non-interactively, running no prompts. */
  yes: boolean;
  /** `--tls`: TLS backend for the non-interactive path. Honoured only with `--yes`. */
  tls?: ProjectAppTLS;
  /** Checks applied to the frame files the integration install writes. */
  checks: InstallChecks;
  logger: Logger;
  /** Aborts when the CLI process shuts down. */
  signal: AbortSignal;
  /** `--shift-ports`: the setup wizard applies a port shift for a conflict without asking. */
  shiftPorts: boolean;
  /**
   * Forwarded to {@link runConfigWizard}: the caller will start services as soon
   * as configuration returns (`noemata compose up`), suppressing the restart prompt.
   */
  intentToStart?: boolean;
}

/**
 * Validate the raw `--tls` flag value. Returns the backend, or `undefined` when
 * the flag was not passed. `--tls` only takes effect on the non-interactive
 * (`--yes`) path, so it requires `--yes`; an invalid value or a bare `--tls`
 * fails cleanly (exit 1).
 */
export function resolveTlsFlag(raw: string | undefined, yes: boolean): ProjectAppTLS | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isProjectAppTLS(raw)) {
    clack.log.error(
      `Invalid --tls value "${raw}". Expected one of: ${PROJECT_APP_TLS_VALUES.join(', ')}.`,
    );
    throw new GracefulExitError(1);
  }
  if (!yes) {
    clack.log.error(
      '--tls applies to the non-interactive setup path; pass it together with --yes.',
    );
    throw new GracefulExitError(1);
  }
  return raw;
}

export function isProjectAppTLS(value: string): value is ProjectAppTLS {
  return (PROJECT_APP_TLS_VALUES as readonly string[]).includes(value);
}

/**
 * Guard the configuration step: it needs either a TTY to prompt or `--yes` to
 * accept defaults. Throws a clean {@link GracefulExitError} (exit 1) otherwise.
 *
 * Exposed separately so callers that configure a project they just resolved
 * (`init`, `up --init`) can check up front, before the location prompt, rather
 * than asking a question they cannot act on.
 */
export function assertConfigurable(interactive: boolean, yes: boolean): void {
  if (yes || interactive) {
    return;
  }
  clack.log.error(
    'Configuration requires an interactive terminal. Re-run with --yes to accept the ' +
      'default settings (local ClickHouse with its default user, files synced to disk, ' +
      'self-signed HTTPS), or run `noemata config` in a terminal.',
  );
  throw new GracefulExitError(1);
}

/**
 * Configure {@link resolved}, choosing between the interactive wizard and the
 * unattended default path:
 *
 * - `--yes` → write the non-interactive config with no prompts (works with or
 *   without a TTY); `--tls` selects its TLS backend.
 * - interactive, no `--yes` → run the full {@link runConfigWizard}.
 * - non-interactive, no `--yes` → fail cleanly via {@link assertConfigurable}
 *   rather than half-rendering a prompt and silently leaving the project
 *   unconfigured.
 *
 * A project that does not exist yet is created here rather than at resolution,
 * so backing out of setup leaves nothing behind — see
 * {@link ResolvedProject.create}.
 *
 * Returns the configured project.
 */
export async function configureProject(
  resolved: ResolvedProject,
  options: ConfigureProjectOptions,
): Promise<Project> {
  assertConfigurable(options.interactive, options.yes);

  const install: InstallOptions = {
    skills: options.skills,
    externalEdits: options.externalEdits,
  };

  if (options.yes) {
    // No prompts on this path, so there is nothing left to back out of.
    await resolved.create?.();
    return applyNonInteractiveConfig(
      resolved.project,
      { tls: options.tls, checks: options.checks, signal: options.signal, ...install },
      options.logger,
    );
  }

  return runConfigWizard(resolved, {
    logger: options.logger,
    signal: options.signal,
    checks: options.checks,
    shiftPorts: options.shiftPorts,
    ...(options.intentToStart ? { intentToStart: true } : {}),
    ...install,
  });
}

/**
 * `noemata init` on a project that already exists: keep every setting, fill
 * what is unset, and refresh the materialized service configs, which a fresh
 * clone does not have. `--yes` fills the unset sections with the defaults, a
 * terminal asks only about them, and a run with neither asks nothing and
 * leaves them unset.
 */
export async function completeProject(
  resolved: ResolvedProject,
  options: ConfigureProjectOptions,
): Promise<Project> {
  const { project } = resolved;
  const install: InstallOptions = {
    skills: options.skills,
    externalEdits: options.externalEdits,
  };
  if (options.yes) {
    return applyNonInteractiveConfig(
      project,
      { tls: options.tls, checks: options.checks, signal: options.signal, ...install },
      options.logger,
    );
  }
  if (options.interactive) {
    return runConfigWizard(resolved, {
      logger: options.logger,
      signal: options.signal,
      checks: options.checks,
      shiftPorts: options.shiftPorts,
      onlyUnset: true,
      ...install,
    });
  }
  await applyProjectConfig(project, {
    interactive: false,
    ...install,
    checks: options.checks,
    logger: options.logger,
    signal: options.signal,
  });
  return project;
}
