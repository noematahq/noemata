import type { FileStoreSchemaStatus } from '@noemata/clickhouse/fs/file_store_schema_upgrade.ts';

/** A connection without a coordinator cannot serve a deployment: the head is a coordinator value. */
export class NoCoordinatorError extends Error {
  constructor() {
    super('The database connection has no coordinator, so no deployment can be read through it.');
    this.name = 'NoCoordinatorError';
  }
  static is(error: unknown): error is NoCoordinatorError {
    return error instanceof NoCoordinatorError;
  }
}

/** The file store's schema is not the one this binary serves; `noemata config` applies it, or the instance is older than the deployment. */
export class FileStoreSchemaNotCurrentError extends Error {
  readonly status: Exclude<FileStoreSchemaStatus, { current: {} }>;

  constructor(status: Exclude<FileStoreSchemaStatus, { current: {} }>) {
    super(describeSchemaStatus(status));
    this.name = 'FileStoreSchemaNotCurrentError';
    this.status = status;
  }

  static is(error: unknown): error is FileStoreSchemaNotCurrentError {
    return error instanceof FileStoreSchemaNotCurrentError;
  }
}

function describeSchemaStatus(status: Exclude<FileStoreSchemaStatus, { current: {} }>): string {
  if ('missing' in status) {
    return 'The file store has no schema; run `noemata config` or `noemata compose up --yes` to prepare deployment storage.';
  }
  if ('stale' in status) {
    return `The file store schema is at ${status.stale.applied.version}/${status.stale.applied.fingerprint}; run \`noemata config\` to apply this version's.`;
  }
  return `The file store schema is at version ${status.outdated.applied}, newer than this binary's; upgrade this instance.`;
}
