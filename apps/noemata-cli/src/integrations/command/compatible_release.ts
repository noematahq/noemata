import { execa } from 'execa';
import semver from 'semver';
import { versionProblems } from '../load_integrations.ts';

/** Published package version, Noemata compatibility range, and SDK peer dependencies. */
export interface PublishedRelease {
  version: string;
  /** Absent for a release that is not an integration package. */
  'noemata.compatibility'?: string;
  peerDependencies?: Record<string, string>;
}

/**
 * The stable releases of `packageName` on the registry that npm uses in
 * `projectDir`, read with `npm view`. npm reads one release as an object and
 * several as an array, and prints nothing when no stable release exists.
 */
export async function listPublishedReleases(
  projectDir: string,
  packageName: string,
): Promise<PublishedRelease[]> {
  const { stdout } = await execa(
    'npm',
    ['view', `${packageName}@*`, 'version', 'noemata.compatibility', 'peerDependencies', '--json'],
    { cwd: projectDir },
  );
  if (stdout.trim() === '') {
    return [];
  }
  const parsed = JSON.parse(stdout) as PublishedRelease | PublishedRelease[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

/** Release selected by `noemata integration add` when the user omits a version. */
export type ReleaseChoice =
  /** The newest release whose ranges admit this Noemata. */
  | { compatible: { version: string } }
  /** Releases that declare ranges exist, and none of them admits this Noemata. */
  | { incompatible: { newest: string; problem: string } }
  /** No release declares a compatibility range; the install proceeds with the name alone. */
  | { unknown: Record<string, never> };

/** Returns the newest release whose Noemata and SDK ranges admit the running versions. */
export function chooseRelease(
  packageName: string,
  releases: readonly PublishedRelease[],
): ReleaseChoice {
  const candidates = releases
    .flatMap((release) => {
      const compatibility = release['noemata.compatibility'];
      return compatibility === undefined ? [] : [{ ...release, compatibility }];
    })
    .sort((a, b) => semver.rcompare(a.version, b.version));
  const [newest] = candidates;
  if (newest === undefined) {
    return { unknown: {} };
  }
  const problemsOf = (candidate: (typeof candidates)[number]): string[] =>
    versionProblems({ packageName, ...candidate }, candidate);
  const compatible = candidates.find((candidate) => problemsOf(candidate).length === 0);
  if (compatible !== undefined) {
    return { compatible: { version: compatible.version } };
  }
  return { incompatible: { newest: newest.version, problem: problemsOf(newest).join('; ') } };
}
