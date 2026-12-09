import type { DeploymentRevision } from './deployment_revision.ts';
import file from './deployment_schema_version.json' with { type: 'json' };

/**
 * The schema versions this build serves, read from
 * `deployment_schema_version.json`. A build publishes at `newest` and serves
 * revisions whose `schema_version` lies between `oldest` and `newest`.
 * `dev-docs/deployment-publication.md` describes when the versions change.
 */
export const SERVED_SCHEMA_VERSIONS: { newest: number; oldest: number } = {
  newest: file.schema_version,
  oldest: file.oldest_served_schema_version,
};

/** Ascending by schema version. Each entry names the first noemata release that serves `schema_version`. */
const RELEASES: readonly { schema_version: number; noemata_version: string }[] = file.releases;

/** The first Noemata release that serves `schemaVersion`, or `null` if none does yet. */
export function releaseServing(schemaVersion: number): string | null {
  return (
    RELEASES.find((release) => release.schema_version >= schemaVersion)?.noemata_version ?? null
  );
}

/** Whether this build serves a revision at `schemaVersion`. */
export function servesSchemaVersion(schemaVersion: number): boolean {
  return (
    schemaVersion >= SERVED_SCHEMA_VERSIONS.oldest && schemaVersion <= SERVED_SCHEMA_VERSIONS.newest
  );
}

/**
 * Returns the lowest schema version a publication over `served` can record.
 * The result is `served`, or the oldest served version when `served` is lower.
 */
export function lowestPublishableSchemaVersion(served: number): number {
  return Math.max(served, SERVED_SCHEMA_VERSIONS.oldest);
}

/** A schema version and the first Noemata release that serves it. */
export interface SchemaVersionRelease {
  schemaVersion: number;
  /** `null` when no release serves the schema version yet. */
  noemataVersion: string | null;
}

/** The schema version and optional schema hash recorded by a revision. */
export type RevisionSchema = Pick<DeploymentRevision, 'schema_version' | 'schema_hash'>;

/** A publication that raises the required version or records another schema hash for the same version. */
export type RequiredVersionBump =
  | { raised: { from: SchemaVersionRelease; to: SchemaVersionRelease } }
  | { schemas: { version: SchemaVersionRelease } };

/**
 * Returns the bump a publication makes when it records `planned` over
 * `served`, or `null` when `planned` does not raise the schema version or
 * change a hash that `served` records.
 */
export function requiredVersionBumpOf(
  served: RevisionSchema,
  planned: RevisionSchema,
): RequiredVersionBump | null {
  const release = (schemaVersion: number): SchemaVersionRelease => ({
    schemaVersion,
    noemataVersion: releaseServing(schemaVersion),
  });
  if (planned.schema_version > served.schema_version) {
    return {
      raised: { from: release(served.schema_version), to: release(planned.schema_version) },
    };
  }
  const differs =
    planned.schema_version === served.schema_version &&
    served.schema_hash !== undefined &&
    planned.schema_hash !== served.schema_hash;
  return differs ? { schemas: { version: release(planned.schema_version) } } : null;
}

/** Returns the release that serves `release.schemaVersion`, or names its schema version when unreleased. */
function describeSchemaVersionRelease(release: SchemaVersionRelease): string {
  return release.noemataVersion === null
    ? `an unreleased build (schema version ${release.schemaVersion})`
    : `noemata ${release.noemataVersion}`;
}

/** The change that needs confirmation and its consequence for other instances, without final periods. */
function bumpEffect(bump: RequiredVersionBump): { change: string; consequence: string } {
  if ('schemas' in bump) {
    return {
      change: `other schemas for schema version ${bump.schemas.version.schemaVersion} than the build that published the served revision`,
      consequence:
        'Instances on that build may reject files that this publication accepts, until they are upgraded to this build',
    };
  }
  const { from, to } = bump.raised;
  return {
    change: `the deployment's required Noemata version from ${describeSchemaVersionRelease(from)} to ${describeSchemaVersionRelease(to)}`,
    consequence:
      'Instances on an older version stop serving the deployment and stop scheduling workflows until they are upgraded',
  };
}

/** The warning shown before a publication with a bump. */
export interface RequiredVersionBumpDescription {
  /** The requirement the publication sets, without a final period. */
  summary: string;
  /**
   * Complete sentences describing the previous requirement or schema risk
   * and the required action.
   */
  detail: string;
}

/** Names the release an instance must run to serve `release.schemaVersion`. */
function updateTarget(release: SchemaVersionRelease): string {
  return release.noemataVersion ?? `a build with schema version ${release.schemaVersion}`;
}

/** Returns the warning shown before a publication with `bump`. */
export function describeRequiredVersionBump(
  bump: RequiredVersionBump,
): RequiredVersionBumpDescription {
  if ('schemas' in bump) {
    const { schemaVersion } = bump.schemas.version;
    return {
      summary: `Publishing this change will require this build's schemas for schema version ${schemaVersion}`,
      detail: `Instances on another build of schema version ${schemaVersion} may reject the published files. Make sure that all instances have been updated to this build before publishing.`,
    };
  }
  const { from, to } = bump.raised;
  return {
    summary: `Publishing this change will require ${describeSchemaVersionRelease(to)}`,
    detail: `Previously, ${describeSchemaVersionRelease(from)} was required. Make sure that all instances have been updated to ${updateTarget(to)} before publishing.`,
  };
}

/** States what a publication with `bump` does and its consequence, as two sentences. */
export function formatRequiredVersionBump(bump: RequiredVersionBump): string {
  const { change, consequence } = bumpEffect(bump);
  return `This publication ${'schemas' in bump ? 'records' : 'raises'} ${change}. ${consequence}.`;
}
