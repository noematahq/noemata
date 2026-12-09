import { ts } from '@noemata/tinyschema';
import { isLoopbackOnlyServer, type ServerConfig } from './server_config.ts';

/**
 * The database account that runs the statements of an authenticated request:
 *
 * - `user`: the credentials that the request supplied. The user needs the
 *   grants that its statements require.
 * - `instance`: the instance identity (`db.clickhouse.instance_identity`). The
 *   request's credentials only prove who the user is.
 */
export type RunAs = 'user' | 'instance';

/**
 * When the server checks the credentials of a session against the database:
 *
 * - `every_request`: before each request. A user that the database no longer
 *   accepts is refused on the next request.
 * - `sign_in`: at sign-in only. Later requests rely on the session until it
 *   ends. Suitable only where another authentication layer sits in front of
 *   the server.
 */
export type SignInVerify = 'sign_in' | 'every_request';

/** The default `sign_in.verify`. */
const DEFAULT_SIGN_IN_VERIFY: SignInVerify = 'every_request';

/** The sign-in page checks a database username and password and starts a session. */
export interface SignInAuthenticationConfig {
  sign_in: {
    run_as: RunAs;
    /** Defaults to `every_request`. */
    verify?: SignInVerify;
  };
}

/**
 * The request has a Basic `Authorization` header with a database username and
 * password. The server checks the header on every request when it runs
 * statements as the instance identity. Without `basic`, the server ignores
 * that header.
 */
export interface BasicAuthenticationConfig {
  basic: {
    run_as: RunAs;
  };
}

/** One way a request proves who its user is. */
type AuthenticationMethodConfig = SignInAuthenticationConfig | BasicAuthenticationConfig;

/**
 * How the server learns who the user of a request is, and which database
 * account runs the request's statements:
 *
 * - `none`: no login. Every request is the user of the instance identity and
 *   runs as it.
 * - `sign_in`: see {@link SignInAuthenticationConfig}.
 * - `basic`: see {@link BasicAuthenticationConfig}.
 *
 * A list enables several methods. A Basic header then takes precedence over
 * a session.
 */
export type AuthenticationConfig =
  'none' | AuthenticationMethodConfig | AuthenticationMethodConfig[];

const runAsSchema = ts.string({ enum: ts.enum('user', 'instance') });

const methodObjectsSchema = ts.taggedUnion([
  ts.robject({
    sign_in: ts.object(
      {
        run_as: runAsSchema,
        verify: ts.string({ enum: ts.enum('sign_in', 'every_request') }),
      },
      { required: ['run_as'] },
    ),
  }),
  ts.robject({ basic: ts.robject({ run_as: runAsSchema }) }),
]);

export const authenticationConfigSchema = ts.exact<AuthenticationConfig>()(
  ts.oneOf([
    methodObjectsSchema,
    ts.string({ enum: ts.enum('none') }),
    ts.array(methodObjectsSchema),
  ]),
);

/**
 * Returns no login for a loopback listener without external TLS. Other
 * listeners default to sign-in as the instance identity.
 */
export function defaultAuthentication(
  server: Pick<ServerConfig, 'hostname' | 'tls'>,
): AuthenticationConfig {
  return isLoopbackOnlyServer(server) ? 'none' : { sign_in: { run_as: 'instance' } };
}

/** The enabled methods of an {@link AuthenticationConfig}, keyed by method, with defaults applied. `none` has no key. */
export interface ResolvedAuthentication {
  sign_in?: { run_as: RunAs; verify: SignInVerify };
  basic?: { run_as: RunAs };
}

/** Returns the methods that `authentication` enables, with the default `verify` applied. */
export function resolveAuthentication(
  authentication: AuthenticationConfig,
): ResolvedAuthentication {
  if (authentication === 'none') {
    return {};
  }
  const resolved: ResolvedAuthentication = {};
  for (const method of [authentication].flat()) {
    if ('sign_in' in method) {
      const { run_as, verify = DEFAULT_SIGN_IN_VERIFY } = method.sign_in;
      resolved.sign_in = { run_as, verify };
    } else {
      resolved.basic = { run_as: method.basic.run_as };
    }
  }
  return resolved;
}
