import type { FileEdit } from '@noemata/integration-sdk';
import { InMemoryContributeStore } from '@noemata/integration-sdk';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { resolveEnabledIntegrations } from '../integrations/enabled.ts';
import { loadProjectIntegrations } from '../integrations/load_integrations.ts';
import { VENDORED_PACKAGE } from '../integrations/vendored.ts';
import type {
  IntegrationLoadProblem,
  LoadedIntegration,
} from '../integrations/loaded_integration.ts';
import {
  type IntegrationRun,
  type ProjectIntegrationContext,
  runIntegrations,
} from '../integrations/run_integration.ts';
import type { PendingEdit } from '../collect/contribute/apply_file_edits.ts';
import { integrationDatabaseSelection } from '../integrations/database_selection.ts';
import { isOutsideRoot } from '../project/is_outside_root.ts';
import { resolveRepoRoot } from '../project/repo_root.ts';
import { deriveOTLPTarget } from '../services/collector/derive_otlp_target.ts';
import { frameValidationHookEdit } from './claude_code_hook/hook_edit.ts';

const CLAUDE_CODE_ID = 'claude_code';

/** The integrations a project enables, in contribute order, and what did not load or resolve. */
export interface ProjectIntegrationSet {
  /** Every integration the project can see: shipped, or provided by a package under `packages`. */
  integrations: LoadedIntegration[];
  enabled: LoadedIntegration[];
  /** Packages that did not load, and ids under `installed` that did not resolve, with the reason. */
  problems: IntegrationLoadProblem[];
}

export async function resolveProjectIntegrations(
  project: Pick<Project, 'dir' | 'config'>,
): Promise<ProjectIntegrationSet> {
  const config = project.config.integrations ?? {};
  const installedIds = Object.keys(config.installed ?? {});
  const { integrations, problems } = await loadProjectIntegrations(
    project.dir,
    Object.keys(config.packages ?? {}),
  );
  const resolved = resolveEnabledIntegrations(integrations, installedIds);
  return {
    integrations,
    enabled: resolved.enabled,
    // An id whose package did not load is reported once, by the loader.
    problems: [
      ...problems,
      ...resolved.problems.filter((problem) => !problems.some((other) => other.id === problem.id)),
    ],
  };
}

/**
 * Whether an integration may write outside the repository: always for one
 * from the package Noemata ships, whether the copy built into the CLI or an
 * installed one, and for another package only when its entry under
 * `integrations.packages` has `trusted: true`.
 */
export function isTrusted(integration: LoadedIntegration, config: ProjectConfig): boolean {
  return (
    integration.packageName === VENDORED_PACKAGE ||
    config.integrations?.packages?.[integration.packageName]?.trusted === true
  );
}

/**
 * Edits the CLI itself makes on an integration's behalf, appended to that
 * integration's contribution. Today only the Claude Code frame-validation hook,
 * which is about `noemata validate` rather than about Claude Code's telemetry.
 */
async function hostFileEdits(
  project: Project,
  integration: LoadedIntegration,
): Promise<FileEdit[]> {
  return integration.id === CLAUDE_CODE_ID
    ? [await frameValidationHookEdit(project, integration)]
    : [];
}

/**
 * Probe and run `contribute()` for every integration in `enabled` (the
 * project's resolved set, see {@link resolveProjectIntegrations}) except the
 * required ones, whose content installs on the collector-independent path.
 * Returns nothing when the project has no collector: contributions need a
 * real OTLP target to point at.
 *
 * `store` is the contribute store the caller will write through, so an
 * integration deciding whether to emit an edit reads the same future state the
 * edits are applied against.
 */
export async function runProjectIntegrations(
  project: Project,
  enabled: readonly LoadedIntegration[],
  store: InMemoryContributeStore,
): Promise<IntegrationRun[]> {
  const collect = project.config.collect;
  if (!collect?.collector) {
    return [];
  }
  const runs = await runIntegrations(
    enabled.filter((integration) => !integration.manifest.required),
    {
      project: buildProjectIntegrationContext(project),
      installed: project.config.integrations?.installed,
      otlp: deriveOTLPTarget(collect.collector, getWorktreePortOffset(project.worktreeName)),
      store,
    },
  );
  return Promise.all(
    runs.map(async (run) => {
      const hostEdits = await hostFileEdits(project, run.integration);
      return hostEdits.length === 0
        ? run
        : {
            ...run,
            contribution: {
              ...run.contribution,
              fileEdits: [...(run.contribution.fileEdits ?? []), ...hostEdits],
            },
          };
    }),
  );
}

/**
 * The file edits the project's integrations would make outside the repository
 * it lives in, as the integration install would classify them. The wizard asks its
 * `external_edits` question from this, so an integration whose config lands
 * inside the repo raises no question, and one reached only through another's
 * `requires` is still counted.
 */
export async function findExternalFileEdits(
  projectDir: string,
  config: ProjectConfig,
  worktreeName: string | null,
): Promise<PendingEdit[]> {
  const project: Project = { name: '', dir: projectDir, config, local: {}, worktreeName };
  const [repoRoot, { enabled }] = await Promise.all([
    resolveRepoRoot(projectDir),
    resolveProjectIntegrations(project),
  ]);
  const runs = await runProjectIntegrations(project, enabled, new InMemoryContributeStore());

  return runs.flatMap((run) =>
    (run.contribution.fileEdits ?? [])
      .filter((edit) => isOutsideRoot(repoRoot, edit.path))
      .map((edit) => ({
        integrationId: run.integration.id,
        integrationName: run.integration.manifest.name,
        packageName: run.integration.packageName,
        trusted: isTrusted(run.integration, config),
        edit,
      })),
  );
}

/**
 * The per-project part of the integration context: where the workspace is and
 * which database the integrations may probe. Shared so the integration install
 * and the wizard's consent question build the same one.
 */
function buildProjectIntegrationContext(project: Project): ProjectIntegrationContext {
  const { db } = project.config;
  return {
    workspaceDir: project.dir,
    logger: SILENT_LOGGER,
    database: db
      ? integrationDatabaseSelection(db, getWorktreePortOffset(project.worktreeName))
      : undefined,
  };
}
