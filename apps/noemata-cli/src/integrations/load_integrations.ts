import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import semver from 'semver';
import {
  type IntegrationDefinition,
  type IntegrationPackage,
  InvalidIntegrationManifestError,
  type PackagedIntegration,
  parseIntegrationPackage,
  readIntegrationPackage,
} from '@noemata/integration-sdk';
import { describeError } from '@noemata/std/error.ts';
import { CORE_PACK_ID } from '@noemata/frames/shared/store/core_packs.ts';
import { getCliVersion } from '../version.ts';
import { shippedPackDir } from '../init/frame_pack_paths.ts';
import { PackageLoadError } from './load_errors.ts';
import type { IntegrationLoadProblem, LoadedIntegration } from './loaded_integration.ts';
import { resolveProjectPackageDir, resolveVendoredPackageDir } from './package_dir.ts';
import { getSDKVersion } from './sdk_version.ts';
import { revisionSettingsProblems, type IntegrationSettingsSchema } from './settings.ts';
import { VENDORED_DEFINITIONS, VENDORED_FRAME_OVERLAYS, VENDORED_PACKAGE } from './vendored.ts';

const SDK_PACKAGE = '@noemata/integration-sdk';

/** pnpm's install-time protocols, rewritten to real ranges when a package is published. */
const PNPM_PROTOCOL = /^(workspace|catalog):/;

async function readJSON(file: string): Promise<unknown> {
  return JSON.parse(await fsp.readFile(file, 'utf-8')) as unknown;
}

async function readSettingsSchema(
  packageDir: string,
  settings: string | null,
): Promise<IntegrationSettingsSchema | null> {
  // The file is the integration's own declaration of its settings shape.
  return settings === null
    ? null
    : ((await readJSON(path.join(packageDir, settings))) as IntegrationSettingsSchema);
}

/** The loaded shape of one of `pkg`'s integrations. */
async function toLoaded(
  pkg: IntegrationPackage,
  packageDir: string,
  source: LoadedIntegration['source'],
  { id, manifest }: PackagedIntegration,
  definition: Promise<IntegrationDefinition>,
  frameOverlays: readonly string[],
): Promise<LoadedIntegration> {
  const [resolvedDefinition, settingsSchema] = await Promise.all([
    definition,
    readSettingsSchema(packageDir, manifest.settings),
  ]);
  const [problem] = revisionSettingsProblems(manifest.revision_settings, settingsSchema);
  if (problem !== undefined) {
    throw new PackageLoadError(`integration "${id}": ${problem}`);
  }
  return {
    id,
    packageName: pkg.packageName,
    version: pkg.version,
    source,
    manifest,
    packageDir,
    packDir: pkg.packageName === VENDORED_PACKAGE ? shippedPackDir(id) : id,
    framesDir: manifest.frames === null ? null : path.join(packageDir, manifest.frames),
    frameOverlays,
    skillsDir: manifest.skills === null ? null : path.join(packageDir, manifest.skills),
    settingsSchema,
    definition: resolvedDefinition,
  };
}

async function loadVendored(): Promise<LoadedIntegration[]> {
  const packageDir = resolveVendoredPackageDir(VENDORED_PACKAGE);
  const pkg = await readIntegrationPackage(packageDir);
  return Promise.all(
    pkg.integrations.map((integration) => {
      const definition = integration.entry === null ? {} : VENDORED_DEFINITIONS[integration.id];
      if (!definition) {
        throw new Error(`shipped integration "${integration.id}" has no entry module`);
      }
      return toLoaded(
        pkg,
        packageDir,
        'vendored',
        integration,
        Promise.resolve(definition),
        VENDORED_FRAME_OVERLAYS[integration.id] ?? [],
      );
    }),
  );
}

let vendored: Promise<LoadedIntegration[]> | undefined;

/**
 * Every integration the CLI ships, with manifests and settings schemas read
 * from the shipped package. Resolved once per process.
 */
export function loadIntegrations(): Promise<LoadedIntegration[]> {
  vendored ??= loadVendored();
  return vendored;
}

/** The `@noemata/integration-sdk` range `packageJson` declares as a peer, or `undefined`. */
export function sdkPeerRange(packageJson: unknown): string | undefined {
  const peers = (packageJson as { peerDependencies?: Record<string, unknown> }).peerDependencies;
  const range = peers?.[SDK_PACKAGE];
  return typeof range === 'string' ? range : undefined;
}

/** The fields of a package release that {@link versionProblems} checks. */
export type VersionedPackage = Pick<
  IntegrationPackage,
  'packageName' | 'version' | 'compatibility'
>;

/**
 * Returns problems with `pkg`'s compatibility or SDK peer ranges. A problem
 * means a range is malformed or excludes the running Noemata or SDK version.
 * Workspace protocol ranges are skipped for linked packages.
 */
export function versionProblems(pkg: VersionedPackage, packageJson: unknown): string[] {
  const problems: string[] = [];
  const cliVersion = getCliVersion();
  const linked = PNPM_PROTOCOL.test(pkg.compatibility);
  if (!linked && semver.validRange(pkg.compatibility) === null) {
    problems.push(`"compatibility" ${pkg.compatibility} is not a semver range`);
  } else if (
    !linked &&
    !semver.satisfies(cliVersion, pkg.compatibility, { includePrerelease: true })
  ) {
    problems.push(
      `${pkg.packageName}@${pkg.version} supports Noemata ${pkg.compatibility}, and this is Noemata ${cliVersion}`,
    );
  }
  const sdkRange = sdkPeerRange(packageJson);
  if (sdkRange === undefined || PNPM_PROTOCOL.test(sdkRange)) {
    return problems;
  }
  const sdkVersion = getSDKVersion();
  if (semver.validRange(sdkRange) === null) {
    problems.push(`the ${SDK_PACKAGE} peer range ${sdkRange} is not a semver range`);
  } else if (!semver.satisfies(sdkVersion, sdkRange, { includePrerelease: true })) {
    problems.push(
      `${pkg.packageName}@${pkg.version} needs ${SDK_PACKAGE} ${sdkRange}, and this Noemata carries ${sdkVersion}`,
    );
  }
  return problems;
}

function isDefinition(value: unknown): value is IntegrationDefinition {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { probe, contribute } = value as { probe?: unknown; contribute?: unknown };
  return (
    (probe === undefined || typeof probe === 'function') &&
    (contribute === undefined || typeof contribute === 'function')
  );
}

/**
 * The default export of `entry`, checked to be an integration definition.
 * Throws {@link PackageLoadError} when the module exports something else; an
 * import failure propagates as is.
 */
export async function importDefinition(
  packageDir: string,
  entry: string,
): Promise<IntegrationDefinition> {
  const entryFile = path.join(packageDir, entry);
  const module = (await import(pathToFileURL(entryFile).href)) as { default?: unknown };
  if (!isDefinition(module.default)) {
    throw new PackageLoadError(`${entry} does not default-export an integration definition`);
  }
  return module.default;
}

/**
 * Load every integration of the package `packageName` from the project's
 * `node_modules`. Throws {@link PackageLoadError} with the reason the
 * integration install reports when the package is missing, declares a Noemata or SDK
 * version range that excludes this CLI, or an entry module exports no
 * integration definition.
 */
async function loadPackage(projectDir: string, packageName: string): Promise<LoadedIntegration[]> {
  const packageDir = resolveProjectPackageDir(projectDir, packageName);
  if (packageDir === null) {
    throw new PackageLoadError(
      `package "${packageName}" is not installed in ${projectDir}; run \`noemata integration add ${packageName}\``,
    );
  }
  const packageJson = await readJSON(path.join(packageDir, 'package.json'));
  let pkg;
  try {
    pkg = parseIntegrationPackage(packageJson);
  } catch (error) {
    if (InvalidIntegrationManifestError.is(error)) {
      throw new PackageLoadError(error.message, { cause: error });
    }
    throw error;
  }
  const [versionProblem] = versionProblems(pkg, packageJson);
  if (versionProblem !== undefined) {
    throw new PackageLoadError(versionProblem);
  }

  // An installed copy of the shipped package gets the same overlays, so a
  // checkout linked into a project carries the docs a built copy has baked in.
  const overlays = packageName === VENDORED_PACKAGE ? VENDORED_FRAME_OVERLAYS : {};
  return Promise.all(
    pkg.integrations.map((integration) =>
      toLoaded(
        pkg,
        packageDir,
        'package',
        integration,
        integration.entry === null
          ? Promise.resolve({})
          : importDefinition(packageDir, integration.entry),
        overlays[integration.id] ?? [],
      ),
    ),
  );
}

/** What a project's integrations resolve to: the integrations that loaded, and the packages or ids that did not. */
export interface ProjectIntegrations {
  integrations: LoadedIntegration[];
  problems: IntegrationLoadProblem[];
}

/** The problem recorded for a package that failed to load, as `loadPackage` throws it. */
function loadProblem(packageName: string, error: unknown): IntegrationLoadProblem {
  // A malformed package.json, a missing settings schema, or an entry module
  // that fails to import is the package's fault as much as a version mismatch
  // is, and is reported the same way.
  return {
    id: packageName,
    reason: PackageLoadError.is(error)
      ? error.message
      : `package "${packageName}" failed to load: ${describeError(error)}`,
  };
}

/**
 * The shipped integrations plus every package under `integrations.packages`,
 * loaded from the project's `node_modules`. A package that cannot load is
 * reported rather than thrown, so one bad package never blocks an install.
 *
 * A project that lists the shipped package itself gets the installed copy in
 * place of the shipped one, falling back to the shipped one when the installed
 * copy fails to load. An id that a package shares with a shipped integration
 * stays with the shipped one. An id that two packages share is given to
 * neither. Each such package is reported.
 */
export async function loadProjectIntegrations(
  projectDir: string,
  packageNames: readonly string[],
): Promise<ProjectIntegrations> {
  const problems: IntegrationLoadProblem[] = [];
  // Memoized, and needed unless an installed copy replaces it, so it reads
  // alongside the packages rather than after them.
  const shippedPromise = loadIntegrations();
  const loaded = new Map(
    await Promise.all(
      packageNames.map(async (packageName) => {
        try {
          return [packageName, await loadPackage(projectDir, packageName)] as const;
        } catch (error) {
          const problem = loadProblem(packageName, error);
          problems.push(
            packageName === VENDORED_PACKAGE
              ? { ...problem, reason: `${problem.reason}; using the copy this Noemata ships` }
              : problem,
          );
          return [packageName, null] as const;
        }
      }),
    ),
  );
  const shipped = loaded.get(VENDORED_PACKAGE) ?? (await shippedPromise);
  const installed = packageNames
    .filter((packageName) => packageName !== VENDORED_PACKAGE)
    .flatMap((packageName) => loaded.get(packageName) ?? []);

  // An id names one pack directory and one settings entry, so two packages
  // cannot both provide it. A shipped integration keeps its id; packages
  // that share an id with each other all lose it.
  const byId = new Map<string, LoadedIntegration>();
  for (const integration of shipped) {
    // The `+` route segment is not a valid integration ID.
    if (integration.id === CORE_PACK_ID) {
      problems.push({
        id: integration.packageName,
        reason: `cannot provide reserved ID "${integration.id}"`,
      });
    } else {
      byId.set(integration.id, integration);
    }
  }
  const claims = Map.groupBy(installed, (integration) => integration.id);
  for (const [id, claimants] of claims) {
    const owner = byId.get(id);
    if (id === CORE_PACK_ID) {
      problems.push(
        ...claimants.map((integration) => ({
          id: integration.packageName,
          reason: `cannot provide reserved ID "${id}"`,
        })),
      );
    } else if (owner !== undefined) {
      problems.push(
        ...claimants.map((integration) => ({
          id: integration.packageName,
          reason: `provides "${id}", which ${owner.packageName} already provides`,
        })),
      );
    } else if (claimants.length > 1) {
      const names = claimants.map((integration) => integration.packageName);
      problems.push(
        ...names.map((name) => ({
          id: name,
          reason: `provides "${id}", which ${names.filter((other) => other !== name).join(' and ')} also provides; remove one of the packages`,
        })),
      );
    } else {
      byId.set(id, claimants[0]!);
    }
  }
  return { integrations: [...byId.values()], problems };
}
