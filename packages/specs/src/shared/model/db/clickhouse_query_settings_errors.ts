/** A ClickHouse settings map sets a setting that only a `db.clickhouse` field may set. */
export class ReservedQuerySettingError extends Error {
  constructor(source: string, setting: string, field: string) {
    super(`${source} sets \`${setting}\`. Set it with \`${field}\` instead.`);
    this.name = 'ReservedQuerySettingError';
  }

  static is(error: unknown): error is ReservedQuerySettingError {
    return error instanceof ReservedQuerySettingError;
  }
}

/** `db.clickhouse.readonly` holds a value other than `1` or `2`. */
export class InvalidReadOnlyLevelError extends Error {
  constructor(level: unknown) {
    super(`db.clickhouse.readonly is ${JSON.stringify(level)}. Set it to 1 or 2.`);
    this.name = 'InvalidReadOnlyLevelError';
  }

  static is(error: unknown): error is InvalidReadOnlyLevelError {
    return error instanceof InvalidReadOnlyLevelError;
  }
}

/** `db.clickhouse.readonly` is `2` while `db.clickhouse.cluster` names a cluster. */
export class ClusterReadOnlyLevelError extends Error {
  constructor(cluster: string) {
    super(
      `db.clickhouse.readonly is 2 while db.clickhouse.cluster reads the \`${cluster}\` cluster. ` +
        'Reading every replica needs the REMOTE grant, which at readonly 2 lets a query call `remote()` against any address. ' +
        'Set db.clickhouse.readonly to 1, or set db.clickhouse.cluster to false.',
    );
    this.name = 'ClusterReadOnlyLevelError';
  }

  static is(error: unknown): error is ClusterReadOnlyLevelError {
    return error instanceof ClusterReadOnlyLevelError;
  }
}
