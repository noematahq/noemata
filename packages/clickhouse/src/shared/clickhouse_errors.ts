/** ClickHouse error code for `UNKNOWN_TABLE`. */
export const TABLE_NOT_FOUND = '60';

/** ClickHouse error code for `UNKNOWN_DATABASE`. */
export const DATABASE_NOT_FOUND = '81';

/**
 * ClickHouse error code for `KEEPER_EXCEPTION` — every coordination failure
 * from the KeeperMap engine surfaces under this single code, so the specific
 * cause is recovered from the message.
 */
export const KEEPER_EXCEPTION = '999';

/** ClickHouse error code for `ACCESS_DENIED` — authenticated, but not granted. */
export const ACCESS_DENIED = '497';

/** ClickHouse error code for `AUTHENTICATION_FAILED` — wrong user or password. */
export const AUTHENTICATION_FAILED = '516';

/** ClickHouse error code for `SETTING_CONSTRAINT_VIOLATION`. */
export const SETTING_CONSTRAINT_VIOLATION = '452';

/**
 * ClickHouse's `Code: 60. DB::Exception: <message>. (UNKNOWN_TABLE)` text. The
 * leading `.*Exception: ` is greedy so a cluster-wrapped error resolves to the
 * innermost exception, and the type needs three consecutive capitals so `(2)`
 * or `(official build)` inside the message is not taken for it. Matches
 * `parseError` in `@clickhouse/client`.
 */
const SERVER_ERROR_TEXT =
  /(?:Code|Error): (?<code>\d+).*Exception: (?<message>.+?)\((?<type>(?=[A-Z0-9_]*[A-Z]{3})[A-Z0-9_]+)\)/s;

/**
 * A ClickHouse server error read from a response body by Noemata's own
 * transports (the raw `fetch` of `executeWithExternalTables`), which run in
 * both the server and the browser without either ClickHouse client package.
 */
export class ClickHouseServerError extends Error {
  /** The numeric ClickHouse error code, e.g. `'60'`. */
  readonly code: string;
  /** The error name, e.g. `'UNKNOWN_TABLE'`. */
  readonly type: string;

  constructor(options: { code: string; type: string; message: string }) {
    super(options.message);
    this.name = 'ClickHouseServerError';
    this.code = options.code;
    this.type = options.type;
  }

  /** The error in `text`, or `undefined` when `text` is not a ClickHouse exception. */
  static parse(text: string): ClickHouseServerError | undefined {
    const groups = SERVER_ERROR_TEXT.exec(text)?.groups;
    if (groups === undefined) {
      return undefined;
    }
    return new ClickHouseServerError({
      code: groups.code!,
      type: groups.type!,
      message: groups.message!,
    });
  }

  static is(error: unknown): error is ClickHouseServerError {
    return error instanceof ClickHouseServerError;
  }
}

/**
 * Whether `error` is a ClickHouse server error carrying `code`.
 * `@clickhouse/client`, `@clickhouse/client-web`, the chDB shim, and
 * {@link ClickHouseServerError} are separate classes, so the check reads the
 * numeric `code` instead of testing `instanceof` against one of them. Node
 * system errors carry non-numeric codes (`ECONNREFUSED`) and never match.
 */
function hasClickHouseCode(error: unknown, code: string): error is Error & { code: string } {
  return error instanceof Error && 'code' in error && error.code === code;
}

/**
 * Whether ClickHouse returned `error` for a statement it received. A
 * transport failure, such as a refused connection or an abort, carries no
 * numeric code.
 */
export function isClickHouseServerError(error: unknown): error is Error & { code: string } {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^[0-9]+$/.test(error.code)
  );
}

export function isTableNotFoundError(error: unknown): boolean {
  return hasClickHouseCode(error, TABLE_NOT_FOUND);
}

export function isDatabaseNotFoundError(error: unknown): boolean {
  return hasClickHouseCode(error, DATABASE_NOT_FOUND);
}

/**
 * The credentials were accepted but the user lacks a grant the statement needs.
 * Distinct from {@link AUTHENTICATION_FAILED}: the fix is a `GRANT`, not a
 * different password.
 */
export function isAccessDeniedError(error: unknown): boolean {
  return hasClickHouseCode(error, ACCESS_DENIED);
}

/** ClickHouse rejected the credentials: the user does not exist or the password is wrong. */
export function isAuthenticationFailedError(error: unknown): boolean {
  return hasClickHouseCode(error, AUTHENTICATION_FAILED);
}

/**
 * ClickHouse rejected a setting value, such as `enable_analyzer = 0` on 26.9
 * and later, or a value that violates a settings-profile constraint.
 */
export function isSettingConstraintViolationError(error: unknown): boolean {
  return hasClickHouseCode(error, SETTING_CONSTRAINT_VIOLATION);
}

/**
 * A strict-mode KeeperMap INSERT rejected because the key already exists (the
 * znode `create` lost the race). The detectable "lost" signal for an
 * insert-if-absent / create-only write.
 */
export function isKeeperNodeExistsError(error: unknown): boolean {
  return hasClickHouseCode(error, KEEPER_EXCEPTION) && error.message.includes('Node exists');
}

/**
 * A strict-mode KeeperMap UPDATE rejected because the znode version moved under
 * it — a concurrent writer committed first. The detectable "lost" signal for a
 * compare-and-set update race.
 */
export function isKeeperBadVersionError(error: unknown): boolean {
  return hasClickHouseCode(error, KEEPER_EXCEPTION) && error.message.includes('Bad version');
}

/**
 * Returns whether a KeeperMap statement failed because an `INSERT` found an
 * existing key or an `ALTER` found a changed version. The coordinator handles
 * both errors as lost races.
 */
export function isKeeperConflictError(error: unknown): boolean {
  return isKeeperNodeExistsError(error) || isKeeperBadVersionError(error);
}
