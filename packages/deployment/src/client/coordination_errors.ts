/** `fs.remote` served with the local coordinator, which keeps the deployment head on this instance's disk. */
export class RemoteCoordinationRequiredError extends Error {
  constructor() {
    super(
      'fs.remote needs `coordination: { clickhouse_keeper: {} }` in the server config (a project sets it in `config/server/server.overrides.yml`), because the local coordinator keeps the deployment head and workflow current records on this instance’s disk.',
    );
    this.name = 'RemoteCoordinationRequiredError';
  }

  static is(error: unknown): error is RemoteCoordinationRequiredError {
    return error instanceof RemoteCoordinationRequiredError;
  }
}

/** Thrown for an `fs.local` server config that names Keeper coordination. The deployment head would then be in ClickHouse, while its revisions are on disk. */
export class LocalCoordinationRequiredError extends Error {
  constructor() {
    super(
      'fs.local keeps the deployment head and workflow current records on disk, so it cannot use `coordination: { clickhouse_keeper: {} }`. Remove that setting from the server config. In a project, remove it from `config/server/server.overrides.yml` and run `noemata compose up`, which writes a new `server.yml`.',
    );
    this.name = 'LocalCoordinationRequiredError';
  }

  static is(error: unknown): error is LocalCoordinationRequiredError {
    return error instanceof LocalCoordinationRequiredError;
  }
}
