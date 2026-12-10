import { isDeepStrictEqual } from 'node:util';
import * as clack from '@clack/prompts';
import type { Logger } from '@noemata/telemetry/logger';
import type { ProjectAppConfig, ProjectAppTLS } from '@noemata/project-config/app/app_config.ts';
import type { ProjectIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { probeSelectableIntegrations } from '../integrations/probe_selectable.ts';
import { updateProject, updateProjectLocal } from '../project/project_files.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import type { InstallChecks } from '../integrations/install_checks.ts';
import { DEFAULT_DB } from '../project/db/project_resource_checks.ts';
import { DEFAULT_FS } from './config_wizard.ts';
import {
  defaultWorkflowsEnabled,
  remoteWorkflowSelection,
} from './steps/workflows/workflows_step.ts';
import { detectLocalAgents } from './detect_agents.ts';
import { runClickHouseCompatibilityStep } from './steps/db/clickhouse_compatibility_step.ts';
import { applyProjectConfig } from './apply_project_config.ts';
import type { InstallOptions } from './install_options.ts';

/**
 * TLS backend the non-interactive path uses when `--tls` is not given. HTTPS by
 * default — `self-signed` gives an encrypted, HTTP/2 connection with no
 * privileged steps (openssl only), so it's the one HTTPS mode that's safe to
 * pick unattended. `mkcert` needs a privileged `mkcert -install` to be
 * browser-trusted (a no-op without a TTY), so it's opt-in via `--tls mkcert`;
 * `--tls none` opts out to plain HTTP.
 */
const DEFAULT_NONINTERACTIVE_TLS: ProjectAppTLS = 'self-signed';

export interface BuildNonInteractiveConfigOptions {
  /**
   * Explicit TLS backend (`--tls`). When set it *overrides* any recorded
   * `app.local.tls` — this is the supported `self-signed` → `mkcert` upgrade
   * path. When omitted, an unset app takes {@link DEFAULT_NONINTERACTIVE_TLS}
   * and an already-configured app is left untouched.
   */
  tls?: ProjectAppTLS;
  /**
   * Integrations to enable when `integrations` is otherwise unset (the resolved
   * set of detected integrations). Ignored once a project carries its own.
   */
  integrations?: ProjectIntegrationsConfig;
}

/**
 * Builds project configuration for non-interactive setup. Fills unset values
 * with the setup defaults and preserves configured sections. An explicit
 * `--tls` overrides `app.local.tls`. Disk drafts under `fs.remote` default to
 * disabled scheduling and the `local` workflow selection, unless the project
 * already selected `non_local`.
 */
export function buildNonInteractiveConfig(
  existing: ProjectConfig,
  options: BuildNonInteractiveConfigOptions = {},
): ProjectConfig {
  return {
    ...existing,
    db: existing.db ?? DEFAULT_DB,
    fs: existing.fs ?? DEFAULT_FS,
    workflows: {
      ...existing.workflows,
      enabled: defaultWorkflowsEnabled(existing),
      ...(existing.fs !== undefined && 'remote' in existing.fs
        ? remoteWorkflowSelection(existing)
        : {}),
    },
    collect: existing.collect ?? { collector: { binary: {} } },
    integrations: existing.integrations ?? options.integrations ?? {},
    app: resolveApp(existing, options.tls),
  };
}

/**
 * Resolve the app config. With no `--tls`: fill an unset app with the default
 * TLS, otherwise leave the user's app untouched. With an explicit `--tls`:
 * override the local app's TLS (preserving its port) — the upgrade path. An
 * external app is left alone either way: its TLS isn't ours to set.
 */
function resolveApp(existing: ProjectConfig, tls: ProjectAppTLS | undefined): ProjectAppConfig {
  if (existing.app && 'external' in existing.app) {
    return existing.app;
  }
  const local = existing.app && 'local' in existing.app ? existing.app.local : undefined;
  const port = local?.port ?? 'auto';
  if (tls === undefined) {
    return existing.app ?? { local: { port, tls: DEFAULT_NONINTERACTIVE_TLS } };
  }
  return { local: { port, tls } };
}

export interface ApplyNonInteractiveConfigOptions extends Partial<InstallOptions> {
  /** Explicit TLS backend (`--tls`). See {@link BuildNonInteractiveConfigOptions.tls}. */
  tls?: ProjectAppTLS;
  /** Checks applied to the frame files the integration install writes. */
  checks: InstallChecks;
  /** Defer the version query when the caller starts ClickHouse after creating the project. */
  deferClickHouseCompatibility?: boolean;
  /** Aborts when the CLI process shuts down. */
  signal: AbortSignal;
}

/**
 * Non-interactive equivalent of the wizard's quick-defaults path: detect and
 * enable the available integrations, fill unset sections via
 * {@link buildNonInteractiveConfig}, record an external ClickHouse release
 * unless deferred, write the project, its `.env`, and managed
 * service configs, and install the integrations. The function runs no prompts.
 * `integrations.external_edits` keeps its default (on) unless
 * `--no-external-edits` says otherwise. Each write outside the project is named
 * in a warning. Returns the configured project.
 */
export async function applyNonInteractiveConfig(
  project: Project,
  options: ApplyNonInteractiveConfigOptions,
  logger: Logger,
): Promise<Project> {
  // Detection only matters when we're filling an unset `integrations` — an
  // existing one is kept as-is — so skip the host probes otherwise.
  const integrations = !project.config.integrations
    ? toIntegrationsConfig(
        await probeSelectableIntegrations(
          project.dir,
          project.config.db ?? DEFAULT_DB,
          getWorktreePortOffset(project.worktreeName),
        ),
      )
    : undefined;

  const paths = getProjectPaths(project);
  const defaults = buildNonInteractiveConfig(project.config, { tls: options.tls, integrations });
  const config = options.deferClickHouseCompatibility
    ? defaults
    : await runClickHouseCompatibilityStep(defaults, {
        envFile: paths.envFile,
        pendingEnv: null,
        portOffset: getWorktreePortOffset(project.worktreeName),
        interactive: false,
      });
  // Advertise the agent panel only where a provider it drives is installed.
  const local = await detectLocalAgents(project);
  const next: Project = { ...project, config, local };

  // An unchanged config keeps its file, including the file's own formatting.
  if (!isDeepStrictEqual(config, project.config)) {
    await updateProject(next);
    clack.log.success(`Wrote ${paths.projectFile}.`);
  }
  if (local !== project.local) {
    await updateProjectLocal(next);
    clack.log.success(`Wrote ${paths.localFile}.`);
  }
  // `--no-skills` / `--no-external-edits` narrow the integration install.
  await applyProjectConfig(next, {
    interactive: false,
    skills: options.skills,
    externalEdits: options.externalEdits,
    checks: options.checks,
    logger,
    signal: options.signal,
  });

  return next;
}

function toIntegrationsConfig(integrations: { id: string }[]): ProjectIntegrationsConfig {
  const installed: Record<string, Record<string, never>> = {};
  for (const integration of integrations) {
    installed[integration.id] = {};
  }
  return { installed };
}
