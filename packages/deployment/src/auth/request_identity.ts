import type { ResolvedAuthentication } from '@noemata/app-config/config/api/authentication_config.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';

/**
 * The user that a session holds. `password` is `null` when the server does
 * not need it after sign-in (see {@link sessionUserFor}).
 */
export interface SessionUser {
  username: string;
  password: string | null;
}

/**
 * Identifies the request's user and the credentials its authentication method
 * supplied:
 *
 * - `none`: the fixed user of a deployment without a login, and no credentials.
 * - `basic`: the credentials of the Basic header.
 * - `sign_in`: the session's credentials, or `null` for a session that holds
 *   no password.
 */
export type RequestIdentity = { username: string } & (
  | { method: 'none'; credentials: null }
  | { method: 'basic'; credentials: BasicAuth }
  | { method: 'sign_in'; credentials: BasicAuth | null }
);

/**
 * Resolves the user of a request. A Basic header counts only when `basic` is
 * enabled, and a session only when `sign_in` is. The header takes precedence.
 * Without an enabled method, every request is the instance identity's user.
 * Returns `null` when a method is enabled and the request satisfies none.
 */
export function resolveRequestIdentity(options: {
  authentication: ResolvedAuthentication;
  instanceIdentity: BasicAuth;
  headerAuth: BasicAuth | null;
  sessionUser: SessionUser | null;
}): RequestIdentity | null {
  const { authentication, instanceIdentity, headerAuth, sessionUser } = options;
  if (!authentication.sign_in && !authentication.basic) {
    return { username: instanceIdentity.username, method: 'none', credentials: null };
  }
  if (authentication.basic && headerAuth !== null) {
    return { username: headerAuth.username, method: 'basic', credentials: headerAuth };
  }
  if (authentication.sign_in && sessionUser !== null) {
    const { username, password } = sessionUser;
    return {
      username,
      method: 'sign_in',
      credentials: password === null ? null : { username, password },
    };
  }
  return null;
}

/** Credentials used for the request's database statements and any required check. */
export interface RequestAccess {
  /** The credentials that run the request's statements. */
  connectAs: BasicAuth;
  /** Whether `connectAs` is the request's user or the instance identity. */
  runAs: 'user' | 'instance';
  /** Whether the server validates the request's credentials before serving it. */
  verify: boolean;
}

/**
 * Returns database access for `request`, from the settings of the
 * authentication method that identified it:
 *
 * - `none`: the instance identity runs the statements, and nothing is checked.
 * - `basic`: with `run_as: instance`, the instance identity runs the
 *   statements and the server checks the header on every request. With
 *   `run_as: user`, the header's credentials run the statements, and
 *   ClickHouse checks them on every statement, so `verify` is `false`. The
 *   API server checks the header before a route that can answer without
 *   a statement as the user.
 * - `sign_in`: `run_as` selects the account in the same way. With
 *   `verify: every_request`, the server checks the session's credentials
 *   before every request. With `verify: sign_in`, they were checked at
 *   sign-in and the server relies on the session.
 *
 * Returns `null` when the request lacks credentials that its method's
 * settings need: a session without a password cannot run as the user or be
 * checked on every request.
 */
export function resolveRequestAccess(options: {
  authentication: ResolvedAuthentication;
  instanceIdentity: BasicAuth;
  request: RequestIdentity;
}): RequestAccess | null {
  const { authentication, instanceIdentity, request } = options;
  switch (request.method) {
    case 'none':
      return { connectAs: instanceIdentity, runAs: 'instance', verify: false };
    case 'basic': {
      // `resolveRequestIdentity` answers `basic` only when the method is enabled.
      const runAs = authentication.basic!.run_as;
      return runAs === 'user'
        ? { connectAs: request.credentials, runAs, verify: false }
        : { connectAs: instanceIdentity, runAs, verify: true };
    }
    case 'sign_in': {
      const { run_as: runAs, verify } = authentication.sign_in!;
      const everyRequest = verify === 'every_request';
      if (request.credentials === null) {
        return runAs === 'user' || everyRequest
          ? null
          : { connectAs: instanceIdentity, runAs, verify: false };
      }
      return {
        connectAs: runAs === 'user' ? request.credentials : instanceIdentity,
        runAs,
        verify: everyRequest,
      };
    }
  }
}

/**
 * Returns the user a session stores after a sign-in with `credentials`. The
 * password is kept only when later requests need it: to run statements as
 * the user, or to check the credentials on every request.
 */
export function sessionUserFor(
  signIn: NonNullable<ResolvedAuthentication['sign_in']>,
  credentials: BasicAuth,
): SessionUser {
  const keepsPassword = signIn.run_as === 'user' || signIn.verify === 'every_request';
  return {
    username: credentials.username,
    password: keepsPassword ? credentials.password : null,
  };
}
