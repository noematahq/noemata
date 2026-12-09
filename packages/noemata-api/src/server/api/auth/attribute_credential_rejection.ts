import { isAuthenticationFailedError } from '@noemata/clickhouse/shared/clickhouse_errors.ts';
import { describeError, someError } from '@noemata/std/error.ts';
import { InternalError, UnauthorizedError } from '@noemata/tinyschema/oats';

/**
 * Returns the error that an authenticated route answers for `error`. With
 * `run_as: user`, the server does not check a session's credentials when
 * `verify` is `sign_in`, and does not separately check a Basic header on the
 * query proxy. ClickHouse then rejects invalid credentials on the first
 * statement that uses them. A rejection does not say whose credentials it is
 * for. The server also connects as the database instance identity, for
 * example to read sessions stored in ClickHouse and to run the disk update.
 *
 * When `error` contains a rejection:
 *
 * - A request whose statements run as the instance identity uses the server's
 *   configured credentials, so the result is an `InternalError` saying that
 *   ClickHouse rejected the server's credentials.
 * - Otherwise `validateRequestAuth` checks the request's credentials once. If
 *   ClickHouse rejects them, the result is an `UnauthorizedError`, and the
 *   browser signs the user out. If ClickHouse accepts them, the result is the
 *   same `InternalError`. If the check fails for another reason, such as an
 *   unreachable ClickHouse, `error` is returned unchanged.
 *
 * Any other error is returned unchanged. `options` is called only for a
 * rejection, because an error raised before the request was authenticated,
 * such as a body that fails validation, has no identity to check.
 */
export async function attributeCredentialRejection(
  error: unknown,
  options: {
    /** Whether the request's statements run as the database instance identity. */
    connectsAsInstanceIdentity: () => boolean;
    validateRequestAuth: () => Promise<void>;
  },
): Promise<unknown> {
  if (!someError(error, isAuthenticationFailedError)) {
    return error;
  }
  const serverRejected = new InternalError(
    `ClickHouse rejected the credentials that the server connects with: ${describeError(error)}`,
    { cause: error },
  );
  if (options.connectsAsInstanceIdentity()) {
    return serverRejected;
  }
  const outcome = await options.validateRequestAuth().then(
    () => 'accepted' as const,
    (validation: unknown) => (validation instanceof UnauthorizedError ? 'rejected' : 'unknown'),
  );
  switch (outcome) {
    case 'rejected':
      return new UnauthorizedError({ cause: error });
    case 'accepted':
      return serverRejected;
    case 'unknown':
      return error;
  }
}
