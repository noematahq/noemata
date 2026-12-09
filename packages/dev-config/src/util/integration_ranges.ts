import { readFileSync } from 'node:fs';
import path from 'node:path';

const SDK_PACKAGE = '@noemata/integration-sdk';

/** Manifest fields used to identify and update first-party integration ranges. */
export interface IntegrationRangeManifest {
  noemata?: { compatibility?: unknown };
  peerDependencies?: Record<string, string>;
}

/** Noemata versions used to compute a first-party integration package's compatibility range. */
export interface WorkspaceReleaseVersions {
  /** The `noemata` version in this workspace. Its next breaking version is the upper bound. */
  noemata: string;
  /**
   * The first `noemata` release that serves the workspace's schema version,
   * or `null` when no release serves it yet.
   */
  firstServingRelease: string | null;
}

/** The `[major, minor, patch]` numbers of `version`, without its prerelease. */
function versionCore(version: string): [number, number, number] {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (match === null) {
    throw new Error(`${version} is not a semver version`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Returns the first version after `version` that may contain breaking changes:
 * the next minor below `1.0.0`, and the next major from `1.0.0`. For example,
 * `0.6.1` gives `0.7.0` and `2.1.0` gives `3.0.0`.
 */
export function nextBreakingVersion(version: string): string {
  const [major, minor] = versionCore(version);
  return major === 0 ? `0.${minor + 1}.0` : `${major + 1}.0.0`;
}

/**
 * Returns a range from the first release serving this workspace's schema
 * version, or the workspace version if no release serves it, to the next
 * breaking version after the workspace version. Both bounds count
 * prereleases: the lower bound includes them and the upper bound excludes
 * the prereleases of the next breaking version. For example, a workspace at
 * `0.6.1` whose schema was first served by `0.4.2` gets `>=0.4.2-0 <0.7.0-0`.
 */
export function compatibilityRange(versions: WorkspaceReleaseVersions): string {
  const [major, minor, patch] = versionCore(versions.firstServingRelease ?? versions.noemata);
  return `>=${major}.${minor}.${patch}-0 <${nextBreakingVersion(versions.noemata)}-0`;
}

/** The fields of `deployment_schema_version.json` that {@link readWorkspaceReleaseVersions} reads. */
interface SchemaVersionFile {
  schema_version: number;
  releases: { schema_version: number; noemata_version: string }[];
}

/** Reads the workspace's Noemata version and the first release that serves its schema version. */
export function readWorkspaceReleaseVersions(repoRoot: string): WorkspaceReleaseVersions {
  const readJSON = <T>(file: string): T =>
    JSON.parse(readFileSync(path.join(repoRoot, file), 'utf8')) as T;
  const { version } = readJSON<{ version: string }>('apps/noemata-cli/package.json');
  const schema = readJSON<SchemaVersionFile>(
    'packages/cwd/src/shared/deployment/deployment_schema_version.json',
  );
  const release = schema.releases.find((entry) => entry.schema_version >= schema.schema_version);
  return { noemata: version, firstServingRelease: release?.noemata_version ?? null };
}

/**
 * Returns the source peer range for the SDK version: every version below the
 * next major. A major SDK release moves outside the range, prompting
 * Changesets to release the integration packages with updated published
 * ranges. For example, `0.4.2` gives `workspace:<1.0.0`. The range stays at
 * the next major below `1.0.0` too, where the published range ends at the
 * next minor: Changesets gives a package a major bump when a peer leaves its
 * range, so each minor release needs a changeset for every integration
 * package instead.
 */
export function sdkPeerSourceRange(sdkVersion: string): string {
  const [major] = versionCore(sdkVersion);
  return `workspace:<${major + 1}.0.0`;
}

/**
 * `manifest` with the SDK peer range of {@link sdkPeerSourceRange} when it is
 * a first-party integration package that declares the SDK as a peer.
 * Returns other manifests unchanged.
 */
export function withSDKPeerSourceRange<T extends IntegrationRangeManifest>(
  manifest: T,
  sdkVersion: string,
): T {
  const peers = manifest.peerDependencies;
  if (manifest.noemata?.compatibility !== 'workspace:^' || peers?.[SDK_PACKAGE] === undefined) {
    return manifest;
  }
  return {
    ...manifest,
    peerDependencies: { ...peers, [SDK_PACKAGE]: sdkPeerSourceRange(sdkVersion) },
  };
}

/**
 * Returns a first-party integration manifest with computed compatibility and
 * SDK peer ranges. A package is first-party when
 * `noemata.compatibility` is `workspace:^`. Other manifests are unchanged.
 */
export function withIntegrationRanges<T extends IntegrationRangeManifest>(
  manifest: T,
  versions: WorkspaceReleaseVersions,
): T {
  const { noemata } = manifest;
  if (noemata?.compatibility !== 'workspace:^') {
    return manifest;
  }
  const range = compatibilityRange(versions);
  const peers = manifest.peerDependencies ?? {};
  return {
    ...manifest,
    noemata: { ...noemata, compatibility: range },
    ...(SDK_PACKAGE in peers ? { peerDependencies: { ...peers, [SDK_PACKAGE]: range } } : {}),
  };
}
