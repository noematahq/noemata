import * as clack from '@clack/prompts';
import { type SkillsSelection } from '@noemata/project-config/integrations/skill_host.ts';
import { InMemoryContributeStore, type InstallSuggestion } from '@noemata/integration-sdk';
import type { ProjectIntegrationsConfig } from '@noemata/project-config/integrations/integrations_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { CORE_PACK_IDS } from '@noemata/frames/shared/store/core_packs.ts';
import { applyFileEdits, type PendingEdit } from '../collect/contribute/apply_file_edits.ts';
import type { LoadedIntegration } from '../integrations/loaded_integration.ts';
import type { IntegrationRun } from '../integrations/run_integration.ts';
import { isOutsideRoot } from '../project/is_outside_root.ts';
import { resolveRepoRoot } from '../project/repo_root.ts';
import { getCliVersion } from '../version.ts';

import {
  isTrusted,
  resolveProjectIntegrations,
  runProjectIntegrations,
} from './integration_contributions.ts';
import { corePackEntries } from './core_pack.ts';
import { listMaterializedFramePackDirs, shippedPackDir } from './frame_pack_paths.ts';
import {
  installFramePacks,
  removeFramePack,
  type FramePackInstallEntry,
} from './install_frame_packs.ts';
import { installSkills, removeSkills, toSkillHostFilter } from './install_skills.ts';
import {
  type InstallOptions,
  resolveExternalEdits,
  resolveSkillsSelection,
} from './install_options.ts';

export interface ApplyIntegrationEditsResult {
  /**
   * Workspace-relative frame-pack paths (`@frames/<pack dir>/…`) this run changed —
   * written or removed. Both matter to the caller's validation scope: a write can
   * break the file itself, and an upstream deletion can break whatever still
   * references it. Excludes byte-identical rewrites, which change nothing.
   */
  framePaths: string[];
}

export interface ApplyIntegrationEditsOptions extends Partial<InstallOptions> {
  /**
   * The ids of the integrations to install, or `null` for every enabled one.
   * A subset installs only those integrations' frame packs, skills, and file
   * edits, and removes no orphaned packs.
   */
  only: ReadonlySet<string> | null;
}

/**
 * Warn about every file this install changed outside {@link repoRoot}, naming
 * each one and how to turn them off. Only fires on an actual write, so a
 * an install that merely could write outside the repository stays quiet.
 */
function reportExternalWrites(repoRoot: string, written: PendingEdit[]): void {
  const external = written.filter((p) => isOutsideRoot(repoRoot, p.edit.path));
  if (external.length === 0) {
    return;
  }
  const lines = external.map(
    (p) => `  ${p.edit.path} — ${p.integrationName}: ${p.edit.description}`,
  );
  clack.log.warn(
    `Updated ${external.length} file${external.length === 1 ? '' : 's'} outside ${repoRoot}:\n` +
      `${lines.join('\n')}\n` +
      'Set integrations.external_edits to false (or pass --no-external-edits) to keep every write inside it.',
  );
}

/** Print what an integration asks the user to install, with every way it lists. */
function reportInstallSuggestions(
  integration: LoadedIntegration,
  suggestions: readonly InstallSuggestion[],
): void {
  for (const suggestion of suggestions) {
    const methods = suggestion.methods.map((method) =>
      `  ${method.label}: ${method.command ?? method.url ?? ''}`.trimEnd(),
    );
    clack.log.info(
      `${integration.manifest.name} needs ${suggestion.subject}${suggestion.required ? '' : ' (optional)'}: ${suggestion.description}\n${methods.join('\n')}`,
    );
  }
}

/**
 * Returns the CLI version for shipped integrations and the package version for
 * other integrations.
 */
function packVersion(integration: LoadedIntegration): string {
  return integration.source === 'vendored' ? getCliVersion() : integration.version;
}

/** The install entry for an integration's frame pack, or none when it ships no frames. */
export function framePackEntry(integration: LoadedIntegration): FramePackInstallEntry[] {
  return integration.framesDir === null
    ? []
    : [
        {
          integrationId: integration.id,
          version: packVersion(integration),
          packDir: integration.packDir,
          integrationName: integration.manifest.name,
          integrationIcon: integration.manifest.icon,
          pack: { dir: integration.framesDir, overlays: integration.frameOverlays },
        },
      ];
}

/**
 * Apply what the project's enabled integrations install and edit: their frame
 * packs and skills, and the file edits they propose against host config
 * (e.g. patching `~/.claude/settings.json` so Claude Code emits OTLP telemetry
 * to our collector).
 *
 * The required integrations' content installs first and unconditionally; the
 * rest need a configured collector. Returns the pack paths it changed, so the
 * caller can scope validation to them.
 */
export async function applyIntegrationEdits(
  project: Project,
  options: ApplyIntegrationEditsOptions,
): Promise<ApplyIntegrationEditsResult> {
  const collect = project.config.collect;
  const integrationsConfig = project.config.integrations ?? {};

  // The CLI flag (when passed) wins over the project's config value; both fall
  // back to the all-hosts / edits-on defaults.
  const skills = resolveSkillsSelection(options.skills, integrationsConfig.skills);
  const externalEdits = resolveExternalEdits(
    options.externalEdits,
    integrationsConfig.external_edits,
  );

  const { enabled, problems } = await resolveProjectIntegrations(project);
  for (const { id, reason } of problems) {
    clack.log.warn(`Skipping "${id}" in integrations: ${reason}.`);
  }
  const { only } = options;
  const selected = (id: string) => only === null || only.has(id);

  // The required content (Noemata's skills and `@noemata/docs` guides, the
  // `@opentelemetry` semantic layer the other packs import) is independent of
  // the OTel collector — it must install even when the user runs Noemata in
  // isolation, with no telemetry stack configured. Handle it first so the
  // collector-dependent early-return below doesn't skip it.
  const framePaths = await installRequiredContent(project, enabled, { skills, only });

  if (!collect?.collector) {
    return { framePaths };
  }

  // Every enabled integration runs, since a contribution can depend on the
  // others; a subset applies only its own edits.
  const { store, repoRoot, runs, edits } = await planIntegrationFileEdits(
    project,
    enabled,
    externalEdits,
  );
  const ofSelected = (list: PendingEdit[]) => list.filter((p) => selected(p.integrationId));
  const editsToApply = ofSelected(edits.allowed);
  const droppedExternal = ofSelected(edits.disallowed);
  const untrusted = ofSelected(edits.untrusted);
  // Frame packs are host-independent — install them whenever the integration
  // is enabled, even if its host tool is missing today.
  const framePacks = collectorFramePackEntries(
    enabled.filter((integration) => selected(integration.id)),
  );

  for (const { integration, probe, contribution } of runs.filter((run) =>
    selected(run.integration.id),
  )) {
    if (!probe.available) {
      clack.log.warn(
        `${integration.manifest.name} is enabled but was not detected on this host${probe.detail ? ` (${probe.detail})` : ''}. Noemata installed its files and packs with default paths and endpoints. Source-owned collector pipelines remain inactive until detection succeeds.`,
      );
    }
    reportInstallSuggestions(integration, contribution.installSuggestions ?? []);
    if (contribution.notes && contribution.notes.length > 0) {
      clack.log.info(`${integration.manifest.name}:\n  ${contribution.notes.join('\n  ')}`);
    }
  }

  // Keep packs for enabled integrations, including required integrations and
  // integrations whose package did not resolve. The id alone does not identify
  // the install directory, so unresolved ids retain both possible directories.
  const keepDirs = new Set([
    ...[...CORE_PACK_IDS].map(shippedPackDir),
    ...Object.keys(integrationsConfig.installed ?? {})
      .filter((id) => !enabled.some((integration) => integration.id === id))
      .flatMap((id) => [shippedPackDir(id), id]),
    ...enabled
      .filter((integration) => integration.manifest.required || integration.framesDir !== null)
      .map((integration) => integration.packDir),
  ]);

  if (droppedExternal.length > 0) {
    clack.log.info(
      `Skipped ${droppedExternal.length} edit${droppedExternal.length === 1 ? '' : 's'} to files outside ${repoRoot} — ` +
        'integrations.external_edits is false (or --no-external-edits was passed).',
    );
  }
  for (const p of untrusted) {
    clack.log.info(
      `Skipped ${p.edit.path} (${p.integrationName}: ${p.edit.description}) — ` +
        `set integrations.packages["${p.packageName}"].trusted to true to allow it.`,
    );
  }

  if (editsToApply.length === 0 && framePacks.length === 0) {
    if (only === null) {
      await maybeRemoveOrphanedFramePacks(project.dir, keepDirs, integrationsConfig);
    }
    return { framePaths };
  }

  if (editsToApply.length > 0) {
    const { written } = await applyFileEdits(editsToApply, store);

    if (written.length > 0) {
      clack.log.success(
        `Applied ${written.length} integration file edit${written.length === 1 ? '' : 's'}.`,
      );
    }
    reportExternalWrites(repoRoot, written);
  }

  const installed = await installFramePacks(framePacks, project.dir);
  framePaths.push(...installed.written, ...installed.removed);

  if (only === null) {
    await maybeRemoveOrphanedFramePacks(project.dir, keepDirs, integrationsConfig);
  }

  return { framePaths };
}

/**
 * Probe and run `contribute()` for the enabled integrations, and split the file
 * edits they propose by whether an install may apply them (see
 * {@link selectFileEdits}). `store` holds the file contents the edits are
 * computed against. Returns no runs when the project has no collector.
 */
export async function planIntegrationFileEdits(
  project: Project,
  enabled: readonly LoadedIntegration[],
  externalEdits: boolean,
): Promise<{
  store: InMemoryContributeStore;
  repoRoot: string;
  runs: IntegrationRun[];
  edits: ReturnType<typeof selectFileEdits>;
}> {
  const store = new InMemoryContributeStore();
  // Independent: the repo root is a `git rev-parse`, the contributions are the
  // integrations' own probes, so they overlap rather than queue.
  const [repoRoot, runs] = await Promise.all([
    resolveRepoRoot(project.dir),
    runProjectIntegrations(project, enabled, store),
  ]);
  return {
    store,
    repoRoot,
    runs,
    edits: selectFileEdits(pendingEditsOf(project, runs), repoRoot, externalEdits),
  };
}

/** The file edits that the contributions in {@link runs} propose. */
function pendingEditsOf(project: Project, runs: readonly IntegrationRun[]): PendingEdit[] {
  return runs.flatMap(({ integration, contribution }) =>
    (contribution.fileEdits ?? []).map((edit) => ({
      integrationId: integration.id,
      integrationName: integration.manifest.name,
      packageName: integration.packageName,
      trusted: isTrusted(integration, project.config),
      edit,
    })),
  );
}

/**
 * Split {@link pending} by whether an install may apply each edit. An edit
 * outside {@link repoRoot}, such as `~/.claude/settings.json`, is `disallowed`
 * when {@link externalEdits} is false, and `untrusted` when its package is not
 * trusted to write outside the repository.
 */
function selectFileEdits(
  pending: readonly PendingEdit[],
  repoRoot: string,
  externalEdits: boolean,
): { allowed: PendingEdit[]; disallowed: PendingEdit[]; untrusted: PendingEdit[] } {
  const inRepo = pending.filter((p) => !isOutsideRoot(repoRoot, p.edit.path));
  const external = pending.filter((p) => isOutsideRoot(repoRoot, p.edit.path));
  if (!externalEdits) {
    return { allowed: inRepo, disallowed: external, untrusted: [] };
  }
  return {
    allowed: [...inRepo, ...external.filter((p) => p.trusted)],
    disallowed: [],
    untrusted: external.filter((p) => !p.trusted),
  };
}

/** The core packs and the packs of the required integrations, which install without a collector. */
function requiredFramePackEntries(enabled: readonly LoadedIntegration[]): FramePackInstallEntry[] {
  return [
    ...corePackEntries(),
    ...enabled
      .filter((integration) => integration.manifest.required)
      .flatMap((integration) => framePackEntry(integration)),
  ];
}

/** The packs of the other enabled integrations, which install only with a collector. */
function collectorFramePackEntries(enabled: readonly LoadedIntegration[]): FramePackInstallEntry[] {
  return enabled
    .filter((integration) => !integration.manifest.required)
    .flatMap((integration) => framePackEntry(integration));
}

/** The frame packs an install writes. */
export function expectedFramePackEntries(
  project: Project,
  enabled: readonly LoadedIntegration[],
): FramePackInstallEntry[] {
  return [
    ...requiredFramePackEntries(enabled),
    ...(project.config.collect?.collector ? collectorFramePackEntries(enabled) : []),
  ];
}

/**
 * Install the content that needs no probe or `contribute()`: the required
 * integrations' frame packs (the `@noemata` guides and self-monitoring
 * dashboards, the `@opentelemetry` semantic layer every other pack imports)
 * and the skills every enabled integration's manifest names, fanned out to
 * every detected skill host destination (`.agents/skills/` always, plus
 * `.claude/skills/` / `.cursor/skills/` when those hosts are present).
 *
 * Runs on the collector-independent path because this content needs no
 * telemetry stack: a project carries the docs and the semantic layer before
 * (or without) ever configuring a collector, and the packs that reference
 * `@opentelemetry/views/*` would dangle otherwise.
 *
 * Returns the workspace-relative pack paths it changed, for the caller's
 * validation scope.
 */
async function installRequiredContent(
  project: Project,
  enabled: readonly LoadedIntegration[],
  options: { skills: SkillsSelection; only: ReadonlySet<string> | null },
): Promise<string[]> {
  const { skills, only } = options;
  // A subset installs the required packs it names, and no core packs.
  const entries =
    only === null
      ? requiredFramePackEntries(enabled)
      : enabled
          .filter((integration) => integration.manifest.required && only.has(integration.id))
          .flatMap((integration) => framePackEntry(integration));

  // Skills always install from source. `integrations.skills` is their only
  // switch: they install at the repository root, so they never cross the
  // boundary `external_edits` governs.
  const skillsDirs = enabled
    .filter((integration) => only === null || only.has(integration.id))
    .flatMap((integration) => (integration.skillsDir === null ? [] : [integration.skillsDir]));

  const hosts = toSkillHostFilter(skills);

  const [packs] = await Promise.all([
    installFramePacks(entries, project.dir),
    // Turning skills off sweeps what an earlier run installed, rather than only
    // declining to add more: the directories sit at the repository root, so
    // leaving them would contradict both the config and the wizard's own
    // "Skipping the agent skills".
    skills === false
      ? only === null
        ? removeSkills(project.dir)
        : Promise.resolve()
      : installSkills(skillsDirs, project.dir, {
          hosts,
          stale: only === null ? 'every' : 'given',
        }),
  ]);

  return [...packs.written, ...packs.removed];
}

/**
 * Remove materialized pack directories that are not in or below `keepDirs`.
 * This removes packs for integrations dropped from the project config and
 * packs for enabled integrations that no longer ship frames. Removal runs only
 * when `integrations.remove_orphans` is true. Required packs are included in
 * `keepDirs`.
 */
async function maybeRemoveOrphanedFramePacks(
  projectDir: string,
  keepDirs: ReadonlySet<string>,
  config: ProjectIntegrationsConfig,
): Promise<void> {
  if (!config.remove_orphans) {
    return;
  }
  const kept = [...keepDirs];
  const orphans = (await listMaterializedFramePackDirs(projectDir)).filter(
    (dir) => !kept.some((keep) => dir === keep || dir.startsWith(`${keep}/`)),
  );
  const results = await Promise.all(
    orphans.map(async (dir) => ({ dir, ...(await removeFramePack(dir, projectDir)) })),
  );
  for (const { dir, removed } of results) {
    if (removed > 0) {
      clack.log.info(
        `Removed ${removed} stale frame file${removed === 1 ? '' : 's'} from @frames/${dir}, whose integration is not enabled.`,
      );
    }
  }
}
