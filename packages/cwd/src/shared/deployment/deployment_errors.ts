import {
  type RequiredVersionBump,
  formatRequiredVersionBump,
  SERVED_SCHEMA_VERSIONS,
} from './deployment_schema_version.ts';

export class StaleDeploymentError extends Error {
  readonly expectedRevision: string | null;
  constructor(expectedRevision: string | null) {
    super(
      `Deployment changed since ${expectedRevision ?? 'initialization'}; refresh and review a new publish plan.`,
    );
    this.name = 'StaleDeploymentError';
    this.expectedRevision = expectedRevision;
  }
  static is(error: unknown): error is StaleDeploymentError {
    return error instanceof StaleDeploymentError;
  }
}

export class InvalidDeploymentContentError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`Cannot publish private or operational content in the shared tree: ${path}`);
    this.name = 'InvalidDeploymentContentError';
    this.path = path;
  }
  static is(error: unknown): error is InvalidDeploymentContentError {
    return error instanceof InvalidDeploymentContentError;
  }
}

export class DeploymentContentMismatchError extends Error {
  readonly path: string;
  constructor(path: string) {
    super(`Deployment file failed its content hash check: ${path}`);
    this.name = 'DeploymentContentMismatchError';
    this.path = path;
  }
  static is(error: unknown): error is DeploymentContentMismatchError {
    return error instanceof DeploymentContentMismatchError;
  }
}

/** A revision id or content hash that cannot name a file of a tree store on disk. */
export class InvalidRevisionTreeNameError extends Error {
  readonly value: string;
  constructor(value: string) {
    super(`Not a revision id or content hash: ${JSON.stringify(value)}`);
    this.name = 'InvalidRevisionTreeNameError';
    this.value = value;
  }
  static is(error: unknown): error is InvalidRevisionTreeNameError {
    return error instanceof InvalidRevisionTreeNameError;
  }
}

/** The deployment serves no revision: `noemata init` has not published generation 0, or the head was lost. */
export class DeploymentNotInitializedError extends Error {
  constructor() {
    super('The deployment serves no revision; run `noemata init` to initialize it.');
    this.name = 'DeploymentNotInitializedError';
  }
  static is(error: unknown): error is DeploymentNotInitializedError {
    return error instanceof DeploymentNotInitializedError;
  }
}

/** A revision at a schema version that this build does not serve. */
export class UnsupportedSchemaVersionError extends Error {
  readonly id: string;
  /**
   * @param schemaVersion The schema version the revision requires.
   * @param release The first noemata release that serves `schemaVersion`, or `null` when the revision names none.
   */
  constructor(id: string, schemaVersion: number, release: string | null) {
    const { oldest, newest } = SERVED_SCHEMA_VERSIONS;
    super(
      schemaVersion < oldest
        ? `Revision ${id} uses schema version ${schemaVersion}, and this build of noemata serves versions ${oldest} to ${newest}. Upgrade the deployment with this build: \`noemata upgrade\`.`
        : release === null
          ? `Revision ${id} requires schema version ${schemaVersion}, and this build of noemata serves versions ${oldest} to ${newest}; upgrade this instance to a newer build. No release serves that version yet.`
          : `Revision ${id} requires noemata ${release} or later; upgrade this instance.`,
    );
    this.name = 'UnsupportedSchemaVersionError';
    this.id = id;
  }
  static is(error: unknown): error is UnsupportedSchemaVersionError {
    return error instanceof UnsupportedSchemaVersionError;
  }
}

/** A publication would raise the deployment's required Noemata version, and the caller did not allow the bump. */
export class RequiredVersionBumpRefusedError extends Error {
  readonly bump: RequiredVersionBump;
  constructor(bump: RequiredVersionBump) {
    super(`${formatRequiredVersionBump(bump)} Nothing was published.`);
    this.name = 'RequiredVersionBumpRefusedError';
    this.bump = bump;
  }
  static is(error: unknown): error is RequiredVersionBumpRefusedError {
    return error instanceof RequiredVersionBumpRefusedError;
  }
}

/** The revision records a different deployment name from the configured name. */
export class DeploymentNameMismatchError extends Error {
  readonly id: string;
  readonly recorded: string;
  readonly configured: string;
  constructor(id: string, recorded: string, configured: string) {
    super(
      `Revision ${id} was published to the deployment "${recorded}", and this instance is configured to read the deployment "${configured}". ` +
        'Set `deployment.name` to the name the revision records, or publish to this deployment from its own project.',
    );
    this.name = 'DeploymentNameMismatchError';
    this.id = id;
    this.recorded = recorded;
    this.configured = configured;
  }
  static is(error: unknown): error is DeploymentNameMismatchError {
    return error instanceof DeploymentNameMismatchError;
  }
}

/** A head restore where the deployment already serves a revision; a head is restored only where none exists. */
export class DeploymentHeadExistsError extends Error {
  readonly current: string;
  constructor(current: string) {
    super(
      `The deployment already serves revision ${current}; a head is restored only where none exists.`,
    );
    this.name = 'DeploymentHeadExistsError';
    this.current = current;
  }
  static is(error: unknown): error is DeploymentHeadExistsError {
    return error instanceof DeploymentHeadExistsError;
  }
}
