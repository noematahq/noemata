import { PUBLISHABLE } from './publishable_packages.mts';
import { RELEASE_BRANCH } from './snapshot_version.mts';

/** One entry of `releases` in the output of `changeset status`. */
export interface PackageRelease {
  name: string;
  type: 'major' | 'minor' | 'patch' | 'none';
  oldVersion: string;
  newVersion: string;
}

/** A published package and the version a release gives it. */
export interface PackageVersion {
  name: string;
  version: string;
}

/**
 * Integration packages with independent versions. Each minor release of
 * `noemata` also releases these packages because their compatibility range
 * ends at the next minor (`packages/integrations/CONTRIBUTING.md`).
 */
const INDEPENDENT_INTEGRATIONS = ['@noemata/integrations', '@noemata/integration-docker'];

/** The releases of published packages among the pending changesets. */
export function publishedReleases(releases: readonly PackageRelease[]): PackageRelease[] {
  const published = new Set(PUBLISHABLE.map(({ name }) => name));
  return releases.filter(({ name, type }) => type !== 'none' && published.has(name));
}

/**
 * Returns a line for each release whose package manifest does not hold the
 * planned version. `versionOf` reads the version in a package's manifest.
 */
export function unappliedReleases(
  releases: readonly PackageRelease[],
  versionOf: (name: string) => string,
): string[] {
  return releases.flatMap(({ name, newVersion }) => {
    const version = versionOf(name);
    return version === newVersion
      ? []
      : [`${name} is at ${version} in its manifest, and the release gives it ${newVersion}.`];
  });
}

/**
 * Returns violations of the release rules in `AGENTS.md` for `base` and the
 * pending changesets. An empty list means the release can be prepared.
 */
export function releaseProblems(base: string, releases: readonly PackageRelease[]): string[] {
  const pending = releases.filter(({ type }) => type !== 'none');
  const published = publishedReleases(releases);
  if (published.length === 0) {
    return ['No pending changeset releases a published package.'];
  }
  const problems = pending
    .filter(({ type, oldVersion }) => type === 'major' && oldVersion.startsWith('0.'))
    .map(
      ({ name, oldVersion, newVersion }) =>
        `${name} would go from ${oldVersion} to ${newVersion}. Below 1.0.0, a breaking change is a \`minor\` changeset.`,
    );
  if (RELEASE_BRANCH.test(base)) {
    return [
      ...problems,
      ...pending
        .filter(({ type }) => type !== 'patch')
        .map(
          ({ name, type, newVersion }) =>
            `${name} has a \`${type}\` changeset (${newVersion}). \`${base}\` receives patch releases only.`,
        ),
    ];
  }
  const noemata = published.find(({ name }) => name === 'noemata');
  if (noemata?.type !== 'minor') {
    return [
      ...problems,
      `\`${base}\` leads to the next minor release of noemata, and the pending changesets give ` +
        `${noemata === undefined ? 'no noemata release' : `noemata ${noemata.newVersion}`}. ` +
        'Prepare a patch release on its `release/<major>.<minor>` branch.',
    ];
  }
  return [
    ...problems,
    ...INDEPENDENT_INTEGRATIONS.filter(
      (name) => !published.some((release) => release.name === name),
    ).map(
      (name) =>
        `${name} has no changeset. Each minor release of noemata releases every integration package.`,
    ),
  ];
}

/** Returns `noemata`'s version as the title, or lists every package version when absent. */
export function releaseTitle(versions: readonly PackageVersion[]): string {
  const noemata = versions.find(({ name }) => name === 'noemata');
  return (noemata === undefined ? versions : [noemata])
    .map(({ name, version }) => `${name} ${version}`)
    .join(', ');
}
