/** The contents of `deployment_schema_version.json`. */
export interface SchemaVersionFile {
  /** The schema version this build publishes at and the newest it serves. */
  schema_version: number;
  /** The oldest schema version this build serves. */
  oldest_served_schema_version: number;
  /** Ascending by schema version. Each entry names the first noemata release that serves `schema_version`. */
  releases: { schema_version: number; noemata_version: string }[];
}

/** The bump a changeset declares for `noemata`. */
export type ChangesetBump = 'patch' | 'minor' | 'major';

export interface SchemaVersionSyncInput {
  /** The file in the working tree. */
  file: SchemaVersionFile;
  /** The file at the base ref, or `null` when the base ref has no file or Git cannot read it. */
  base: SchemaVersionFile | null;
  /** The effective hash of the working tree's schemas. */
  hash: string;
  /** The effective hash of each snapshot in the working tree, by schema version. */
  snapshots: ReadonlyMap<number, string>;
  /** The effective hash of each snapshot at the base ref, by schema version. */
  baseSnapshots: ReadonlyMap<number, string>;
  /** The bumps for `noemata` in the changesets the branch adds. */
  changesets: readonly ChangesetBump[];
  /** The `noemata` version in the working tree, which decides the bump a breaking change needs. */
  noemataVersion: string;
}

/** What `pnpm all` changes under `schema_versions/`, and what it cannot resolve. */
export interface SchemaVersionSync {
  /** The schema version whose snapshot is written from the working tree's schemas, or `null`. */
  write: number | null;
  /** The schema versions whose snapshots are removed, because this build no longer serves them. */
  remove: number[];
  /** What the developer must change. The sync writes nothing while a problem remains. */
  problems: string[];
}

const FILE = 'packages/cwd/src/shared/deployment/deployment_schema_version.json';

/** The bump a breaking change needs: `minor` below `1.0.0`, where a minor release may break, and `major` from `1.0.0`. */
export function breakingBump(noemataVersion: string): ChangesetBump {
  return noemataVersion.startsWith('0.') ? 'minor' : 'major';
}

/**
 * Decides what keeps the snapshots in line with the schema version file and
 * the working tree's schemas. The snapshot of `schema_version` follows the
 * schemas until the file in the working tree or at the base ref records a
 * release that serves the version. Every other snapshot that the base ref
 * holds is never changed.
 */
export function syncSchemaVersions(input: SchemaVersionSyncInput): SchemaVersionSync {
  const { file, base, hash, snapshots, baseSnapshots, changesets, noemataVersion } = input;
  const breaking = breakingBump(noemataVersion);
  const newest = file.schema_version;
  const oldest = file.oldest_served_schema_version;
  const problems: string[] = [];
  const raise = `Set \`schema_version\` to ${newest + 1} in ${FILE} and add a changeset with a \`minor\` bump for \`noemata\`. When this build can no longer serve the revisions that older builds published, also set \`oldest_served_schema_version\` to ${newest + 1}${breaking === 'major' ? ' and add a `major` bump instead' : ''}.`;
  if (oldest > newest) {
    problems.push(
      `The oldest served schema version ${oldest} is above the schema version ${newest} in ${FILE}.`,
    );
  }
  // A branch from before the release commit has no entry for the version in its own file.
  const release = [...file.releases, ...(base?.releases ?? [])].find(
    (entry) => entry.schema_version >= newest,
  );
  for (const [version, baseHash] of baseSnapshots) {
    if (version === newest && release === undefined) {
      continue;
    }
    const local = snapshots.get(version);
    if (local !== undefined && local !== baseHash) {
      problems.push(
        `The snapshot of schema version ${version} differs from the one at the base ref, which other builds record. Restore the base ref's snapshot module.`,
      );
    }
  }
  const current = snapshots.get(newest);
  let write: number | null = null;
  if (release === undefined) {
    if (current !== hash) {
      write = newest;
    }
  } else if (current === undefined) {
    problems.push(
      `noemata ${release.noemata_version} serves schema version ${newest}, and its snapshot is missing from the working tree. Restore it. ${raise}`,
    );
  } else if (current !== hash) {
    problems.push(
      `The authored-file schemas accept different documents than schema version ${newest}, which noemata ${release.noemata_version} serves. ${raise}`,
    );
  }
  const remove = [...snapshots.keys()].filter((version) => version < oldest).sort((a, b) => a - b);
  if (base !== null) {
    const major = changesets.includes('major');
    const minor = major || changesets.includes('minor');
    if (oldest > base.oldest_served_schema_version && !(breaking === 'major' ? major : minor)) {
      problems.push(
        `The oldest served schema version changed from ${base.oldest_served_schema_version} to ${oldest}. Add a changeset with a \`${breaking}\` bump for \`noemata\`.`,
      );
    } else if (newest > base.schema_version && !minor) {
      problems.push(
        `The schema version changed from ${base.schema_version} to ${newest}. Add a changeset with a \`minor\` bump for \`noemata\`.`,
      );
    }
  }
  return { write: problems.length === 0 ? write : null, remove, problems };
}

/** Returns the `noemata` bump in a changeset, or `null` when the package is absent. */
export function noemataBump(changeset: string): ChangesetBump | null {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(changeset)?.[1] ?? '';
  const match = /^['"]?noemata['"]?:\s*(patch|minor|major)\s*$/m.exec(frontmatter);
  return (match?.[1] as ChangesetBump | undefined) ?? null;
}

/**
 * Adds a release entry for the newest schema version when no entry covers it.
 * `version` is the Noemata version assigned by `changeset version`.
 */
export function recordSchemaVersionRelease(
  file: SchemaVersionFile,
  version: string,
): SchemaVersionFile {
  const covered = file.releases.some((release) => release.schema_version >= file.schema_version);
  return covered
    ? file
    : {
        ...file,
        releases: [
          ...file.releases,
          { schema_version: file.schema_version, noemata_version: version },
        ],
      };
}
