import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { DEFAULT_DEPLOYMENT_NAME } from '@noemata/app-config/config/app/deployment_config.ts';
import {
  type IntegrationPackage,
  InvalidIntegrationManifestError,
  isJSONObject,
  type PackagedIntegration,
  parseIntegrationPackage,
} from '@noemata/integration-sdk';
import { describeError } from '@noemata/std/error.ts';
import { createValidatorFromJSONSchema } from '@noemata/tinyschema';
import { deploymentSettingsFile } from '@noemata/cwd/deployment/settings';
import { openCheckoutFrameStore } from '../../project/checkout_frame_store.ts';
import { projectSettingsOf } from '../../project/deployment/project_deployment_settings.ts';
import { framePackEntry } from '../../init/apply_integrations.ts';
import { corePackEntries } from '../../init/core_pack.ts';
import { shippedPackDir } from '../../init/frame_pack_paths.ts';
import { type FramePackInstallEntry, installFramePacks } from '../../init/install_frame_packs.ts';
import { discoverSkills, NOEMATA_SKILL_PREFIX } from '../../init/install_skills.ts';
import { dirExists } from '../../util/dir_exists.ts';
import { resolveEnabledIntegrations } from '../enabled.ts';
import { PackageLoadError } from '../load_errors.ts';
import {
  importDefinition,
  loadIntegrations,
  sdkPeerRange,
  versionProblems,
} from '../load_integrations.ts';
import type { LoadedIntegration } from '../loaded_integration.ts';
import { revisionSettingsProblems, type IntegrationSettingsSchema } from '../settings.ts';
import { VENDORED_PACKAGE } from '../vendored.ts';

/** One thing that keeps the package from loading or installing as published. */
export interface CheckProblem {
  /** `package.json`, an integration id, or a frame id. */
  subject: string;
  message: string;
}

export interface CheckReport {
  /** `null` when `package.json` could not be read as an integration package. */
  packageName: string | null;
  version: string | null;
  /** The ids the package provides, in manifest order. */
  ids: string[];
  problems: CheckProblem[];
}

/** Why the entry module cannot be used: it fails to import, or exports no definition. */
async function entryProblems(
  packageDir: string,
  { entry }: PackagedIntegration,
): Promise<string[]> {
  if (entry === null) {
    return [];
  }
  try {
    await importDefinition(packageDir, entry);
    return [];
  } catch (error) {
    return [
      PackageLoadError.is(error)
        ? error.message
        : `entry module ${entry} failed to import: ${describeError(error)}`,
    ];
  }
}

/** Why the skill pack would not install: a missing directory, a malformed skill, or an id without the prefix. */
async function skillProblems(
  packageDir: string,
  { manifest }: PackagedIntegration,
): Promise<string[]> {
  if (manifest.skills === null) {
    return [];
  }
  const dir = path.join(packageDir, manifest.skills);
  if (!(await dirExists(dir))) {
    return [`skills directory ${manifest.skills} does not exist`];
  }
  try {
    const skills = await discoverSkills(dir);
    if (skills.length === 0) {
      return [`${manifest.skills} holds no skill (a directory with a SKILL.md)`];
    }
    return skills
      .filter((skill) => !skill.id.startsWith(NOEMATA_SKILL_PREFIX))
      .map((skill) => `skill "${skill.id}" must start with "${NOEMATA_SKILL_PREFIX}"`);
  } catch (error) {
    return [describeError(error)];
  }
}

/**
 * Why the settings schema cannot validate settings: missing, not JSON, not an
 * object schema, or not compilable. Also lists `revision_settings` keys the
 * schema does not declare.
 */
async function settingsProblems(
  packageDir: string,
  { manifest }: PackagedIntegration,
): Promise<string[]> {
  if (manifest.settings === null) {
    return revisionSettingsProblems(manifest.revision_settings, null);
  }
  const raw = await fsp
    .readFile(path.join(packageDir, manifest.settings), 'utf-8')
    .catch(() => null);
  if (raw === null) {
    return [`settings schema ${manifest.settings} does not exist`];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return [`settings schema ${manifest.settings} is not valid JSON: ${describeError(error)}`];
  }
  if (!isJSONObject(parsed) || parsed.type !== 'object') {
    return [`settings schema ${manifest.settings} must be a JSON Schema with "type": "object"`];
  }
  // The file is the integration's own declaration of its settings shape.
  const declared: unknown = parsed;
  const schema = declared as IntegrationSettingsSchema;
  try {
    createValidatorFromJSONSchema(schema);
    return revisionSettingsProblems(manifest.revision_settings, schema);
  } catch (error) {
    return [`settings schema ${manifest.settings} cannot be compiled: ${describeError(error)}`];
  }
}

/** Where a project installs the pack of the package's integration `id`. */
function checkPackDir(pkg: IntegrationPackage, id: string): string {
  return pkg.packageName === VENDORED_PACKAGE ? shippedPackDir(id) : id;
}

/**
 * Install the package's frame packs into a temporary workspace beside the
 * shipped packs its `requires` reach, and run the offline validation
 * `noemata validate` runs. Every error is a problem keyed by the frame's id.
 */
async function framePackProblems(
  packageDir: string,
  pkg: IntegrationPackage,
  shipped: readonly LoadedIntegration[],
  signal: AbortSignal,
): Promise<CheckProblem[]> {
  const problems: CheckProblem[] = [];
  const own: FramePackInstallEntry[] = [];
  const checked = await Promise.all(
    pkg.integrations.map(async ({ id, manifest }) => {
      if (manifest.frames === null) {
        return null;
      }
      const dir = path.join(packageDir, manifest.frames);
      return { id, manifest, dir, exists: await dirExists(dir) };
    }),
  );
  for (const entry of checked) {
    if (entry === null) {
      continue;
    }
    const { id, manifest, dir, exists } = entry;
    if (!exists) {
      problems.push({ subject: id, message: `frames directory ${manifest.frames} does not exist` });
      continue;
    }
    own.push({
      integrationId: id,
      version: pkg.version,
      packDir: checkPackDir(pkg, id),
      integrationName: manifest.name,
      integrationIcon: manifest.icon,
      pack: { dir },
    });
  }
  if (own.length === 0) {
    return problems;
  }

  // The shipped packs the package's frames may reference: what its `requires`
  // reach, plus the ones every project has, including the core pack. Its own
  // ids are left out so a check of the shipped package itself installs each
  // pack once.
  const ownIds = new Set(pkg.integrations.map(({ id }) => id));
  const requiredIds = pkg.integrations
    .flatMap(({ manifest }) => manifest.requires)
    .filter((id) => !ownIds.has(id));
  const { enabled } = resolveEnabledIntegrations(shipped, requiredIds);
  const required = enabled.flatMap((integration) =>
    ownIds.has(integration.id) ? [] : framePackEntry(integration),
  );

  const workspaceDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-check-'));
  try {
    await installFramePacks([...corePackEntries(), ...required, ...own], workspaceDir, {
      report: false,
    });
    // Integration packs are written for ClickHouse. The temporary pack
    // workspace has no deployment, so check packs using the default deployment name.
    const resources = resourceChecksOf(clickhouseSQLDriver, DEFAULT_DEPLOYMENT_NAME);
    const store = await openCheckoutFrameStore(
      // This temporary workspace has no project config, so it holds the settings
      // file of a project without one.
      {
        dir: workspaceDir,
        signal,
        files: [deploymentSettingsFile(projectSettingsOf({}, []))],
      },
      { dialect: resources.dialect, resources, credentials: null, planner: null },
    );
    const { diagnostics } = await store.validateAll();
    // The workspace paths are in a temporary directory, so a problem names the frame id.
    for (const { id, message } of diagnostics.errors.toSorted((a, b) => a.id.localeCompare(b.id))) {
      problems.push({ subject: id, message });
    }
  } finally {
    await fsp.rm(workspaceDir, { recursive: true, force: true });
  }
  return problems;
}

/**
 * Check the integration package at `packageDir` the way a project would load
 * and install it: the manifest, the Noemata and SDK version ranges, each entry
 * module, each skill pack, each settings schema, and the frame packs validated
 * against the running version beside the shipped packs they require. Reports
 * every problem found rather than the first.
 */
export async function checkIntegrationPackage(
  packageDir: string,
  signal: AbortSignal,
): Promise<CheckReport> {
  const failed = (message: string): CheckReport => ({
    packageName: null,
    version: null,
    ids: [],
    problems: [{ subject: 'package.json', message }],
  });
  const raw = await fsp.readFile(path.join(packageDir, 'package.json'), 'utf-8').catch(() => null);
  if (raw === null) {
    return failed(`${packageDir} has no package.json`);
  }
  let packageJson: unknown;
  try {
    packageJson = JSON.parse(raw);
  } catch (error) {
    return failed(`not valid JSON: ${describeError(error)}`);
  }
  let pkg: IntegrationPackage;
  try {
    pkg = parseIntegrationPackage(packageJson);
  } catch (error) {
    if (InvalidIntegrationManifestError.is(error)) {
      return failed(error.message);
    }
    throw error;
  }

  const problems: CheckProblem[] = versionProblems(pkg, packageJson).map((message) => ({
    subject: 'package.json',
    message,
  }));
  if (
    pkg.integrations.some(({ entry }) => entry !== null) &&
    sdkPeerRange(packageJson) === undefined
  ) {
    problems.push({
      subject: 'package.json',
      message: 'has an entry module but declares no @noemata/integration-sdk peer dependency',
    });
  }

  const shipped = await loadIntegrations();
  const shippedIds = new Set(shipped.map(({ id }) => id));
  const known = new Set([...shipped.map(({ id }) => id), ...pkg.integrations.map(({ id }) => id)]);
  const [perIntegration, packProblems] = await Promise.all([
    Promise.all(
      pkg.integrations.map(async (integration) => {
        const messages = [
          ...(pkg.packageName !== VENDORED_PACKAGE && shippedIds.has(integration.id)
            ? [`has the id of an integration Noemata ships; choose another id`]
            : []),
          // A requirement on another npm package cannot be resolved without a
          // project, so only ids that nothing here provides are reported.
          ...integration.manifest.requires
            .filter((id) => !known.has(id))
            .map(
              (id) =>
                `requires "${id}", which is neither shipped with Noemata nor provided by this package`,
            ),
          ...(
            await Promise.all([
              entryProblems(packageDir, integration),
              skillProblems(packageDir, integration),
              settingsProblems(packageDir, integration),
            ])
          ).flat(),
        ];
        return messages.map((message) => ({ subject: integration.id, message }));
      }),
    ),
    framePackProblems(packageDir, pkg, shipped, signal),
  ]);
  problems.push(...perIntegration.flat(), ...packProblems);

  return {
    packageName: pkg.packageName,
    version: pkg.version,
    ids: pkg.integrations.map(({ id }) => id),
    problems,
  };
}

/** One line per problem, `subject: message`. */
export function formatCheckProblems(problems: readonly CheckProblem[]): string {
  return problems.map((problem) => `${problem.subject}: ${problem.message}`).join('\n');
}
