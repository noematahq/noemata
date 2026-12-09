import fsp from 'node:fs/promises';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { InvalidIntegrationManifestError, parseIntegrationPackage } from '@noemata/integration-sdk';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { updateProject } from '../../project/project_files.ts';
import { framePackPaths, readFramePackManifest } from '../../init/frame_pack_paths.ts';
import { dirExists } from '../../util/dir_exists.ts';
import { loadProjectIntegrations } from '../load_integrations.ts';
import type { LoadedIntegration } from '../loaded_integration.ts';
import { getCliVersion } from '../../version.ts';
import {
  chooseRelease,
  listPublishedReleases,
  type PublishedRelease,
} from './compatible_release.ts';
import {
  detectPackageManager,
  ensurePackageJSON,
  installPackage,
  type PackageManager,
} from './package_manager.ts';
import { parseIntegrationSpec } from './spec.ts';

/** Registry lookup and package installation operations used by `add`. */
export interface AddIntegrationOptions {
  install?: (manager: PackageManager, projectDir: string, spec: string) => Promise<void>;
  listReleases?: (projectDir: string, packageName: string) => Promise<PublishedRelease[]>;
}

/**
 * Returns an install spec for `name` when the user omits a version. Selects
 * the newest release whose Noemata and SDK ranges admit the running versions.
 * Returns `name` if no release declares a compatibility range and exits if
 * every release with a range excludes the running versions.
 */
async function compatibleSpec(
  projectDir: string,
  name: string,
  listReleases: NonNullable<AddIntegrationOptions['listReleases']>,
): Promise<string> {
  const choice = chooseRelease(name, await listReleases(projectDir, name));
  if ('compatible' in choice) {
    return `${name}@${choice.compatible.version}`;
  }
  if ('incompatible' in choice) {
    clack.log.error(
      `No release of ${name} supports Noemata ${getCliVersion()}: ${choice.incompatible.problem}. Upgrade Noemata, or name a version with \`noemata integration add ${name}@<version>\`.`,
    );
    throw new GracefulExitError(1);
  }
  return name;
}

/**
 * The pack directories of `provided` that exist under `@frames/` without a
 * manifest: directories holding the user's own frames, which the package's
 * pack would be written into.
 */
async function occupiedPackDirs(
  projectDir: string,
  provided: readonly LoadedIntegration[],
): Promise<string[]> {
  const checked = await Promise.all(
    provided
      .filter((integration) => integration.framesDir !== null)
      .map(async ({ packDir }) => {
        const [exists, manifest] = await Promise.all([
          dirExists(framePackPaths(projectDir, packDir).installDir),
          readFramePackManifest(projectDir, packDir),
        ]);
        return exists && manifest === null ? [packDir] : [];
      }),
  );
  return checked.flat();
}

/** The package name a local checkout declares. */
async function packageNameAt(dir: string): Promise<string> {
  const raw = await fsp.readFile(path.join(dir, 'package.json'), 'utf-8').catch(() => null);
  if (raw === null) {
    clack.log.error(`${dir} has no package.json, so it is not an integration package.`);
    throw new GracefulExitError(1);
  }
  try {
    return parseIntegrationPackage(JSON.parse(raw) as unknown).packageName;
  } catch (error) {
    if (InvalidIntegrationManifestError.is(error)) {
      clack.log.error(error.message);
      throw new GracefulExitError(1);
    }
    throw error;
  }
}

/**
 * Enable an integration for the project. An id the project can already see
 * (shipped, or provided by an installed package) is recorded under
 * `integrations.installed`. A package or a path is installed with the
 * project's package manager first and recorded under `integrations.packages`.
 * A package named without a version installs its newest release whose
 * Noemata compatibility and SDK peer ranges admit the running versions.
 * A package providing one integration also has that integration's id recorded
 * under `installed`, while one providing several has its ids listed for a
 * second `add`, as does one that did not load. Leaves `noemata.json` unchanged
 * when an id conflicts with another integration or a pack directory contains
 * files no integration installed. Returns the project with the updated
 * config, written to `noemata.json`.
 */
export async function addIntegration(
  project: Project,
  spec: string,
  options: AddIntegrationOptions = {},
): Promise<Project> {
  const install = options.install ?? installPackage;
  const integrations = project.config.integrations ?? {};
  const installed = integrations.installed ?? {};
  const packages = integrations.packages ?? {};
  const visible = await loadProjectIntegrations(project.dir, Object.keys(packages));
  const parsed = await parseIntegrationSpec(spec, {
    cwd: process.cwd(),
    knownIds: visible.integrations.map((integration) => integration.id),
  });

  if ('integration' in parsed) {
    const { id } = parsed.integration;
    if (id in installed) {
      clack.log.info(`${id} is already enabled for ${project.name}.`);
      return project;
    }
    const next = await write(project, { ...integrations, installed: { ...installed, [id]: {} } });
    clack.log.success(`Enabled ${id} for ${project.name}.`);
    return next;
  }

  let target: string;
  if ('path' in parsed) {
    target = parsed.path.dir;
  } else if (parsed.package.spec === parsed.package.name) {
    target = await compatibleSpec(
      project.dir,
      parsed.package.name,
      options.listReleases ?? listPublishedReleases,
    );
  } else {
    target = parsed.package.spec;
  }
  const packageName = 'path' in parsed ? await packageNameAt(parsed.path.dir) : parsed.package.name;
  const manager = await detectPackageManager(project.dir);
  if (await ensurePackageJSON(project.dir)) {
    clack.log.info(
      `Created ${path.join(project.dir, 'package.json')} to hold the project's integration packages.`,
    );
  }
  clack.log.step(`Installing ${target} with ${manager}`);
  await install(manager, project.dir, target);
  // Loaded beside the project's other packages, so an id two of them provide is found.
  const loaded = await loadProjectIntegrations(project.dir, [
    ...new Set([...Object.keys(packages), packageName]),
  ]);
  const problem = loaded.problems.find((entry) => entry.id === packageName);
  if (problem && problem.reason.includes('invalid integration manifest')) {
    clack.log.error(
      `${packageName} is not an integration package: ${problem.reason}. It stays installed but was not enabled.`,
    );
    throw new GracefulExitError(1);
  }
  if (problem && problem.reason.startsWith('provides "')) {
    clack.log.error(`${packageName} ${problem.reason}. It stays installed but was not enabled.`);
    throw new GracefulExitError(1);
  }

  const provided = loaded.integrations.filter(
    (integration) => integration.packageName === packageName,
  );
  const occupied = await occupiedPackDirs(project.dir, provided);
  if (occupied.length > 0) {
    clack.log.error(
      `${packageName} installs its frames at ${occupied.map((dir) => `@frames/${dir}/`).join(', ')}, which already holds files that no integration installed. Move them, then run \`noemata integration add ${packageName}\` again. The package stays installed but was not enabled.`,
    );
    throw new GracefulExitError(1);
  }
  // Only a package providing one integration is enabled here; what a package
  // that did not load provides is unknown until it does.
  const enabledId = problem === undefined && provided.length === 1 ? provided[0]!.id : null;
  if (packageName in packages && (enabledId === null || enabledId in installed)) {
    clack.log.info(`${packageName} is already enabled for ${project.name}.`);
    return project;
  }
  const next = {
    ...integrations,
    packages: { ...packages, [packageName]: packages[packageName] ?? {} },
    ...(enabledId === null
      ? {}
      : { installed: { ...installed, [enabledId]: installed[enabledId] ?? {} } }),
  };
  const written = await write(project, next);
  if (enabledId !== null) {
    clack.log.success(`Enabled ${enabledId} from ${packageName} for ${project.name}.`);
  }
  if (problem) {
    clack.log.warn(
      `${packageName} was installed but did not load: ${problem.reason}. Run \`noemata integration add ${packageName}\` again once it does.`,
    );
  }
  if (enabledId === null && provided.length > 0) {
    const ids = provided.map((integration) => integration.id).join(', ');
    clack.log.info(
      `${packageName} provides ${ids}. Enable one with \`noemata integration add <id>\`.`,
    );
  }
  return written;
}

/** Write `config` as the project's `integrations`. */
async function write(
  project: Project,
  config: NonNullable<Project['config']['integrations']>,
): Promise<Project> {
  const next: Project = { ...project, config: { ...project.config, integrations: config } };
  await updateProject(next);
  return next;
}
