import * as clack from '@clack/prompts';
import { draftsOnDisk, type FSConfig } from '@noemata/app-config/config/app/fs_config.ts';
import type { Logger } from '@noemata/telemetry/logger';
import { servesSchemaVersion } from '@noemata/cwd/deployment/schema_version';
import type { Project } from '@noemata/project-config/project_config.ts';
import { findChangingEdits, type PendingEdit } from '../collect/contribute/apply_file_edits.ts';
import { expectedFramePackEntries, planIntegrationFileEdits } from '../init/apply_integrations.ts';
import { readFramePackManifest } from '../init/frame_pack_paths.ts';
import { resolveExternalEdits } from '../init/install_options.ts';
import { resolveProjectIntegrations } from '../init/integration_contributions.ts';
import { loadServerConfig } from '../project/deployment/load_server_config.ts';
import { isProjectSettingsFileCurrent } from '../project/deployment/project_deployment_settings.ts';
import type { LoadedIntegration } from './loaded_integration.ts';

/** A frame pack whose installed copy differs from what an install would write. */
export interface OutdatedFramePack {
  /** The pack directory under `@frames/`. */
  packDir: string;
  /** The version an install would write. */
  expectedVersion: string;
  /**
   * The installed version and the newest schema version of the build that
   * installed it, or `null` when the pack is not installed. Each field is
   * `null` in a manifest recorded by a build before that field existed.
   */
  installed: { version: string | null; schemaVersion: number | null } | null;
}

/** How the installed integration content differs from what `integration reinstall` would write. */
export interface IntegrationDrift {
  framePacks: OutdatedFramePack[];
  /** Edits to files such as `~/.claude/settings.json` that an install would apply. */
  fileEdits: PendingEdit[];
  /**
   * Whether `.settings.json` is missing or differs from the settings projected
   * from `noemata.json`.
   */
  settingsFile: boolean;
}

/**
 * Compare the installed frame packs and the files the enabled integrations
 * edit with what `noemata integration reinstall` would write. Writes nothing.
 * Compares the frame packs only when {@link fs}, the server's effective
 * file-store config, serves `@frames/` from disk.
 */
export async function findIntegrationDrift(
  project: Project,
  fs: FSConfig,
): Promise<IntegrationDrift> {
  const config = project.config.integrations ?? {};
  const { enabled } = await resolveProjectIntegrations(project);
  // A server without a disk draft serves the published revision, so the packs
  // under `@frames/` are not what it serves.
  const entries = draftsOnDisk(fs) ? expectedFramePackEntries(project, enabled) : [];

  const [framePacks, fileEdits, settingsCurrent] = await Promise.all([
    Promise.all(
      entries.map(async (entry): Promise<OutdatedFramePack | null> => {
        const manifest = await readFramePackManifest(project.dir, entry.packDir);
        const pack: OutdatedFramePack = {
          packDir: entry.packDir,
          expectedVersion: entry.version,
          installed:
            manifest === null
              ? null
              : {
                  // The manifest is read without validation, and older builds
                  // recorded neither field.
                  version: typeof manifest.version === 'string' ? manifest.version : null,
                  schemaVersion:
                    typeof manifest.schemaVersion === 'number' ? manifest.schemaVersion : null,
                },
        };
        // A matching version can still sit at an unserved schema version: a
        // package that kept its version across a Noemata upgrade, or a
        // development build.
        return pack.installed?.version === entry.version && !isUnserved(pack) ? null : pack;
      }),
    ).then((packs) => packs.filter((pack) => pack !== null)),
    findOutdatedFileEdits(project, enabled, resolveExternalEdits(undefined, config.external_edits)),
    isProjectSettingsFileCurrent(project, enabled),
  ]);
  return { framePacks, fileEdits, settingsFile: !settingsCurrent };
}

async function findOutdatedFileEdits(
  project: Project,
  enabled: readonly LoadedIntegration[],
  externalEdits: boolean,
): Promise<PendingEdit[]> {
  if (!project.config.collect?.collector) {
    return [];
  }
  const { store, edits } = await planIntegrationFileEdits(project, enabled, externalEdits);
  return findChangingEdits(edits.allowed, store);
}

/** Whether this build no longer serves the schema version that {@link pack} was installed at. */
function isUnserved(pack: OutdatedFramePack): boolean {
  const schemaVersion = pack.installed?.schemaVersion ?? null;
  return schemaVersion !== null && !servesSchemaVersion(schemaVersion);
}

function describeOutdatedPack(pack: OutdatedFramePack): string {
  const { packDir, expectedVersion, installed } = pack;
  if (installed === null) {
    return `  @frames/${packDir}/ is not installed`;
  }
  if (isUnserved(pack)) {
    return `  @frames/${packDir}/ was installed at schema version ${installed.schemaVersion}, which this build no longer serves`;
  }
  if (installed.version === null) {
    return `  @frames/${packDir}/ was installed by an older build`;
  }
  return `  @frames/${packDir}/ is at ${installed.version}, not ${expectedVersion}`;
}

/**
 * Report installed integration content that differs from what
 * `noemata integration reinstall` would write: a warning for an outdated pack
 * or an unapplied file edit, and an error for a pack installed at a schema
 * version this build no longer serves. Returns whether such a pack exists.
 */
export async function reportIntegrationDrift(
  project: Project,
  logger: Logger,
): Promise<{ unserved: boolean }> {
  // The server's effective config, so `compose up --edit` and server overrides
  // decide whether it serves `@frames/` from disk.
  const { fs } = await loadServerConfig(project, logger);
  const { framePacks, fileEdits, settingsFile } = await findIntegrationDrift(project, fs);
  if (framePacks.length === 0 && fileEdits.length === 0 && !settingsFile) {
    return { unserved: false };
  }
  const sections = [
    ...(framePacks.length > 0
      ? [`Frame packs differ from this build:\n${framePacks.map(describeOutdatedPack).join('\n')}`]
      : []),
    ...(fileEdits.length > 0
      ? [
          `Integration edits are not applied:\n${fileEdits
            .map((p) => `  ${p.edit.path} — ${p.integrationName}: ${p.edit.description}`)
            .join('\n')}`,
        ]
      : []),
    ...(settingsFile
      ? ['.settings.json is missing or differs from the settings projected from ' + 'noemata.json.']
      : []),
  ];
  const message = `${sections.join('\n')}\nRun \`noemata integration reinstall --project ${project.dir}\` to install them.`;
  const unserved = framePacks.some(isUnserved);
  if (unserved) {
    clack.log.error(message);
  } else {
    clack.log.warn(message);
  }
  return { unserved };
}
