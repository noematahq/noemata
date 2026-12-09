import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Logger } from '@noemata/telemetry/logger';

import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectFSConfig } from '@noemata/project-config/fs/fs_config.ts';
import { readEnvFile, updateEnvFile } from '@noemata/deployment/env/env_file.ts';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { NOEMATA_PASSWORD, NOEMATA_USERNAME } from '../project/current_user.ts';
import { DEFAULT_DB } from '../project/db/project_resource_checks.ts';
import { requiresNamedClickHouseAccount } from '../project/db/requires_named_account.ts';
import { updateProject, updateProjectLocal } from '../project/project_files.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import type { InstallChecks } from '../integrations/install_checks.ts';
import { listRunningServices, stopAllForProject } from '../services/process/running.ts';
import { isUnconfigured, type ResolvedProject } from '../project/resolve_project.ts';
import { runServices } from '../up/run_services.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import { introWelcome } from '../util/intro_welcome.ts';
import { offerPortShiftForConflicts } from '../services/process/port_shift.ts';
import { applyProjectConfig } from './apply_project_config.ts';
import { projectAgents } from './detect_agents.ts';
import type { InstallOptions } from './install_options.ts';
import { runAgentsStep } from './steps/agents/agents_step.ts';
import { runAppStep } from './steps/app/app_step.ts';
import { runCollectStep } from './steps/collect/collect_step.ts';
import { runSummaryStep } from './steps/summary/summary_step.ts';
import { runClickHouseAccountStep } from './steps/db/clickhouse_account_step.ts';
import { runClickHouseCompatibilityStep } from './steps/db/clickhouse_compatibility_step.ts';
import { runDatabaseStep } from './steps/db/database_step.ts';
import { runExternalEditsStep } from './steps/external_edits/external_edits_step.ts';
import { runFSStep } from './steps/fs/fs_step.ts';
import { runSkillsStep } from './steps/skills/skills_step.ts';
import { runWorkflowsStep } from './steps/workflows/workflows_step.ts';

/**
 * Shared base defaults — local binary ClickHouse with its default user, files
 * served straight off this directory. Used by both the interactive quick-setup
 * path here and the non-interactive (`--yes`) path in
 * {@link buildNonInteractiveConfig}, so the two never drift on the
 * database/file-store choice. The paths diverge only on the genuinely
 * interactive-vs-headless decisions (integrations and TLS).
 */
export const DEFAULT_FS: ProjectFSConfig = { local: {} };

export interface RunConfigWizardOptions extends Partial<InstallOptions> {
  /**
   * When `true`, the caller (typically `noemata compose up` on a fresh
   * project) will start services as soon as the wizard returns.
   * Suppresses the running-services restart prompt so we don't fight with
   * the outer flow.
   */
  intentToStart?: boolean;
  /**
   * `noemata init` on a project that already exists: run only the steps whose
   * section is unset, keep every value that is set, and write the project files
   * even when nothing changed, so a fresh clone gets its service configs.
   */
  onlyUnset?: boolean;
  /** Checks applied to the frame files the integration install writes. */
  checks: InstallChecks;
  /** `--shift-ports`: apply a port shift for a conflict without asking. */
  shiftPorts: boolean;
  /**
   * The logger of the port-conflict check, the integration install and its
   * online validation, and the restart prompt.
   */
  logger: Logger;
  /** Aborts when the CLI process shuts down. */
  signal: AbortSignal;
}

/**
 * Run the configuration wizard against {@link resolved}. Returns the project as
 * it stands after the wizard: with the new config when the answers changed
 * anything, unchanged otherwise. Callers that started with a stale in-memory
 * `project` reference should always replace it with the returned value.
 *
 * Every prompt here is cancellable and none of them writes. A project that
 * does not exist yet is created at the confirm step, together with the config
 * it will hold, so an abandoned setup leaves the filesystem as it found it.
 */
export async function runConfigWizard(
  resolved: ResolvedProject,
  options: RunConfigWizardOptions,
): Promise<Project> {
  const { project } = resolved;
  const paths = getProjectPaths(project);
  const portOffset = getWorktreePortOffset(project.worktreeName);

  let config = project.config;
  let local = project.local;

  // First run = the project has none of the wizard-managed sections set. Use the
  // same predicate `noemata compose up` uses to decide whether to run the wizard at all
  // (`isUnconfigured`), so the two never disagree.
  const isFirstRun = isUnconfigured(project);

  if (isFirstRun) {
    // No-op when project resolution already opened the box (e.g. after a
    // `No project found…` prompt); prints it for an existing-but-unconfigured
    // project, where resolution didn't prompt.
    introWelcome();
  } else {
    clack.intro(`${options.onlyUnset ? 'Initialize' : 'Configure'} ${project.name}`);
  }
  // Whether a step runs: every step on a full configuration, only the unset ones for `init` on an existing project.
  const asks = (set: boolean): boolean => !options.onlyUnset || !set;

  // Collected by the ClickHouse account step, written only once the project exists: the
  // wizard's own guarantee is that backing out leaves the filesystem untouched,
  // and `.env` sits inside a directory `create()` may not have made yet. When
  // the step does not run, `prepareProjectEnv` writes the accounts that `.env` lacks.
  let pendingEnv: Record<string, string> | null = null;

  // On first run, offer a one-keystroke path: accept sensible defaults for the
  // database and file storage and only ask about the choices that are genuinely
  // per-user — integrations and HTTPS. Re-runs always show the full wizard.
  const useDefaults =
    isFirstRun &&
    answerOrExit(
      await clack.confirm({
        message: 'Use the default settings? (Fully local stack)',
        initialValue: true,
      }),
    );

  if (useDefaults) {
    // Fill only what's unset — never clobber a section an unconfigured-but-
    // partially-hand-edited project already carries. The database, file storage,
    // and collector all take their defaults; only integrations and HTTPS (below)
    // are asked.
    config = { ...config, db: config.db ?? DEFAULT_DB, fs: config.fs ?? DEFAULT_FS };
    config = await runCollectStep(config, { useDefaults: true, portOffset });
  } else {
    // Only hint on first-run setup; power users re-running the wizard
    // don't need the discoverability nudge each time.
    if (isFirstRun) {
      clack.log.info('Advanced settings (ports, versions, Docker images) live in noemata.json.');
    }
    const askedDatabase = asks(config.db !== undefined);
    if (askedDatabase) {
      config = await runDatabaseStep(config);
    }
    const askedFS = asks(config.fs !== undefined);
    if (askedFS) {
      config = await runFSStep(config);
    }
    // The file-store answer determines whether the account needs a username.
    const requireUsername = requiresNamedClickHouseAccount(config);
    if (config.db && (askedDatabase || (askedFS && requireUsername))) {
      pendingEnv = await runClickHouseAccountStep(paths.envFile, config.db, {
        requireUsername,
        portOffset,
      });
    }
    if (asks(config.collect !== undefined)) {
      config = await runCollectStep(config, { portOffset });
    }
    // After the collect step, which decides whether the ClickHouse integration is installed.
    config = await runClickHouseCompatibilityStep(config, {
      envFile: paths.envFile,
      pendingEnv,
      portOffset,
      interactive: true,
    });
  }

  // After the collect step, so they can ask about what the chosen integrations
  // actually write — and persist the answers, which every later unattended
  // integration install reads. Two separate keys because they govern different things:
  // `external_edits` covers writes that leave the repository, `skills` covers
  // the agent skills installed at its root.
  if (asks(config.integrations?.external_edits !== undefined)) {
    config = await runExternalEditsStep(project.dir, config, project.worktreeName);
  }
  if (asks(config.integrations?.skills !== undefined)) {
    config = await runSkillsStep(project.dir, config);
  }

  if (asks(config.app !== undefined)) {
    config = await runAppStep(config);
  }
  if (asks(config.workflows?.enabled !== undefined)) {
    config = await runWorkflowsStep(config);
  }

  // `noemata init` on an existing project asks about the agent panel when
  // neither config file sets `agents`; a full configuration always asks. The
  // step asks nothing when no supported agent is installed. The answer is
  // stored in this machine's `noemata.local.json`.
  if (asks(projectAgents(project) !== undefined)) {
    local = await runAgentsStep({ dir: project.dir, config, local });
  }

  // The managed services bind well-known ports (ClickHouse 8123/9000, collector
  // 4318/4317, server 3210). If any is already taken by a process this project
  // doesn't own, offer to shift the whole stack to a free band before we write.
  config =
    (await offerPortShiftForConflicts(
      { ...project, config },
      paths,
      options.logger,
      options.shiftPorts ? 'yes' : 'ask',
    )) ?? config;

  const next: Project = { ...project, config, local };

  const hasChanges = await runSummaryStep(
    project,
    next,
    await describeAccountChange(paths.envFile, pendingEnv),
  );

  if (!hasChanges && !options.onlyUnset) {
    // Nothing to write. For a project that doesn't exist yet that also means
    // nothing was created, so returning would hand the caller (`noemata compose up`) a
    // project it would then try to start from a directory that isn't there.
    // Non-zero: it asked for a configured project and has none.
    if (resolved.create) {
      clack.outro('Nothing was written. Run `noemata init` when you want to set this up.');
      throw new GracefulExitError(1);
    }
    clack.log.info('No changes to apply.');
    return project;
  }

  if (hasChanges) {
    const spinner = clack.spinner();
    spinner.start('Writing noemata.json…');
    await resolved.create?.();
    await Promise.all([
      updateProject(next),
      local === project.local ? null : updateProjectLocal(next),
    ]);
    if (pendingEnv) {
      await updateEnvFile(paths.envFile, pendingEnv);
    }
    spinner.stop('Config written.');
  }

  // Nothing the install writes needs a prompt here: the steps above already
  // asked, once, and persisted the answers as `integrations.external_edits` and
  // `integrations.skills`. `skills` / `externalEdits` pass through untouched
  // (`undefined` = not set on the CLI), so the install falls back to that
  // config.
  await applyProjectConfig(next, {
    interactive: true,
    skills: options.skills,
    externalEdits: options.externalEdits,
    checks: options.checks,
    logger: options.logger,
    signal: options.signal,
  });

  if (options.intentToStart) {
    clack.outro('Starting services…');
    return next;
  }

  await promptRestartIfRunning(next, options);

  return next;
}

/**
 * Returns the summary line when the wizard changes the ClickHouse account in
 * `.env`, or `null` when the account step did not run or made no change.
 */
async function describeAccountChange(
  envFile: string,
  pendingEnv: Record<string, string> | null,
): Promise<string | null> {
  if (pendingEnv === null) {
    return null;
  }
  const existing = await readEnvFile(envFile);
  if (Object.entries(pendingEnv).every(([key, value]) => existing[key] === value)) {
    return null;
  }
  const password = pendingEnv[NOEMATA_PASSWORD] ? 'with a password' : 'without a password';
  return `ClickHouse account: ${pendingEnv[NOEMATA_USERNAME]} ${password} (written to .env)`;
}

/**
 * After the wizard writes new configs, the on-disk service state can
 * diverge from what's currently running (a supervisor started under
 * the previous config still owns its ports and reads its old
 * `collector.yml`). Detect that and offer to restart in-place.
 *
 * Restart is detached so the wizard terminal isn't held captive: the
 * user always has the option to `noemata compose up` later if they want an
 * attached session.
 */
async function promptRestartIfRunning(
  project: Project,
  options: RunConfigWizardOptions,
): Promise<void> {
  const { logger, signal } = options;
  const running = await listRunningServices(project);

  if (running.length === 0) {
    // `noemata init` and `noemata config` print the next step once the
    // deployment is prepared.
    return;
  }

  const names = running
    .map((r) => r.name)
    .sort()
    .join(', ');

  const restart = answerOrExit(
    await clack.confirm({
      message: `${running.length} service(s) running (${names}). Restart now to apply the new config?`,
      initialValue: true,
    }),
    // Everything the command was asked to do is already done — config written,
    // integrations installed, binaries provisioned. This offers an extra
    // action on top, so backing out of it is a success, not a cancelled run.
    0,
  );

  if (!restart) {
    clack.outro('Run `noemata compose stop && noemata compose up` to apply changes.');
    return;
  }

  await stopAllForProject(project);
  // A restart-to-apply-config from the wizard: report where the UI is but don't
  // pop a browser — the user asked to apply config, not to launch the app.
  await runServices(project, {
    serviceOutput: 'terminal',
    detach: true,
    dev: false,
    yes: false,
    open: false,
    logger,
    signal,
    shiftPorts: options.shiftPorts,
    install: { skills: options.skills, externalEdits: options.externalEdits },
  });

  clack.outro(`Restart complete. Logs are in ${getProjectPaths(project).logDir}.`);
}
