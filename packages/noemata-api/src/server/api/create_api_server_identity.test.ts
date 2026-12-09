import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthenticationConfig } from '@noemata/app-config/config/api/authentication_config.ts';
import type { SessionConfig } from '@noemata/app-config/config/api/session_config.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import {
  startStubClickHouse,
  stubClickHouseStatement,
  stubClickHouseUser,
  type StubClickHouse,
} from '../testing/stub_clickhouse.ts';
import {
  basicAuthHeader,
  createTestAPIServer,
  type TestAPIServer,
} from '../testing/test_api_server.ts';

/** A header with the Basic credentials of `username`. */
function basic(username: string): { authorization: string } {
  return { authorization: basicAuthHeader(username, 'secret') };
}

/** A sign-in that runs as the instance identity and relies on the session after sign-in. */
const SIGN_IN_AS_INSTANCE: AuthenticationConfig = {
  sign_in: { run_as: 'instance', verify: 'sign_in' },
};

/**
 * The `Cookie` header a browser sends after receiving `setCookie`. A later
 * `Set-Cookie` for the same name replaces an earlier one. Uses the raw
 * `name=value` pairs, because a session cookie's value contains an encoded `;`.
 */
function cookieHeader(setCookie: string[]): string {
  const cookies = new Map<string, string>();
  for (const header of setCookie) {
    const pair = header.split(';')[0]!;
    cookies.set(pair.slice(0, pair.indexOf('=')), pair);
  }
  return [...cookies.values()].join('; ');
}

/** SQL statement used to check credentials. */
const CHECK = 'SELECT 1 FORMAT TabSeparated';

describe('createAPIServer authentication and database identity', () => {
  let clickhouse: StubClickHouse;
  const servers: TestAPIServer[] = [];

  beforeAll(async () => {
    // The stub rejects `mallory` as ClickHouse rejects a wrong password.
    clickhouse = await startStubClickHouse({ rejectedUsers: ['mallory'] });
  });

  afterAll(async () => {
    await Promise.all(servers.map((server) => server.dispose()));
    await clickhouse.close();
  });

  /** Returns the user and SQL of each statement that reached ClickHouse since the last call. */
  function statements() {
    return clickhouse.requests.splice(0).map((request) => ({
      user: stubClickHouseUser(request),
      statement: stubClickHouseStatement(request).replace(/\s+/g, ' ').trim(),
    }));
  }

  /**
   * Starts an `fs.local` server with `authentication`, and a one-hour session
   * in `storage`, which defaults to a cookie.
   */
  async function start(
    authentication: AuthenticationConfig,
    storage: SessionConfig['storage'] = { client: {} },
  ) {
    const server = await createTestAPIServer({
      clickhouseUrl: clickhouse.url,
      logLevel: 'fatal',
      config: {
        api: {
          ...testAppSingleTenantConfig.api,
          server: { ...testAppSingleTenantConfig.api.server, port: 3000 },
          authentication,
          session: { storage, lifetime: '1h' },
        },
        db: {
          clickhouse: {
            hosts: clickhouse.url,
            instance_identity: TEST_INSTANCE_IDENTITY,
          },
        },
      },
    });
    servers.push(server);
    statements();

    /** Sends `SELECT 7` through the proxy, and returns the status and the statements ClickHouse received. */
    const query = async (headers: Record<string, string> = {}) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/internal/db/clickhouse/_proxy?query=SELECT+7',
        headers,
        payload: '',
      });
      return { status: response.statusCode, statements: statements() };
    };

    /** Signs in as `username`, and returns the status, the session cookie header, and the statements ClickHouse received. */
    const signIn = async (username: string, headers: Record<string, string> = {}) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/internal/auth/login',
        headers,
        payload: { basic: { username, password: 'secret' } },
      });
      const setCookie = [response.headers['set-cookie'] ?? []].flat();
      return {
        status: response.statusCode,
        cookie: cookieHeader(setCookie),
        maxAge: setCookie.map((header) => /Max-Age=(\d+)/.exec(header)?.[1]),
        statements: statements(),
      };
    };

    /** The username that `/internal/auth/current_user` answers, or the status of a refusal. */
    const currentUser = async (headers: Record<string, string> = {}) => {
      const response = await server.app.inject({
        method: 'GET',
        url: '/internal/auth/current_user',
        headers,
      });
      return response.statusCode === 200 ? response.json().user.username : response.statusCode;
    };

    /** Signs out with `cookie`, and returns the status and the cookies that the response sets. */
    const signOut = async (cookie: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/internal/auth/logout',
        headers: { cookie },
      });
      return {
        status: response.statusCode,
        setCookie: [response.headers['set-cookie'] ?? []].flat(),
      };
    };

    /** Returns the status of a GET to `url` and the statements ClickHouse received. */
    const get = async (url: string, headers: Record<string, string> = {}) => {
      const response = await server.app.inject({ method: 'GET', url, headers });
      return { status: response.statusCode, statements: statements() };
    };

    return { query, signIn, signOut, currentUser, get };
  }

  it('`sign_in`: ends a session one lifetime after sign-in, in a cookie and in the store', async () => {
    const signedInAt = Date.UTC(2026, 0, 10, 12);
    vi.useFakeTimers({ toFake: ['Date'], now: signedInAt });
    try {
      /** The user of a request 30, 59 and 61 minutes after sign-in, with the cookie from sign-in. */
      const usersAfterSignIn = async (storage: SessionConfig['storage']) => {
        const server = await start(SIGN_IN_AS_INSTANCE, storage);
        vi.setSystemTime(signedInAt);
        const { cookie } = await server.signIn('jane');
        const users: unknown[] = [];
        for (const minutes of [30, 59, 61]) {
          vi.setSystemTime(signedInAt + minutes * 60_000);
          users.push(await server.currentUser({ cookie }));
        }
        return users;
      };
      expect({
        cookie: await usersAfterSignIn({ client: {} }),
        stored: await usersAfterSignIn({ memory: {} }),
      }).toEqual({
        cookie: ['jane', 'jane', 401],
        stored: ['jane', 'jane', 401],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('`sign_in`: sign-out clears a session cookie and removes a stored session', async () => {
    /** Signs in and out, and returns what the sign-out did to the session. */
    const signOut = async (storage: SessionConfig['storage']) => {
      const server = await start(SIGN_IN_AS_INSTANCE, storage);
      const { cookie } = await server.signIn('jane');
      const { status, setCookie } = await server.signOut(cookie);
      return {
        status,
        clearsCookie: setCookie.some((header) => header.includes('Max-Age=0')),
        userOfTheCookieFromSignIn: await server.currentUser({ cookie }),
      };
    };
    expect({
      cookie: await signOut({ client: {} }),
      stored: await signOut({ memory: {} }),
    }).toEqual({
      // The server keeps no record of a session in a cookie, so a copy of the
      // cookie is accepted until the session's lifetime ends.
      cookie: { status: 200, clearsCookie: true, userOfTheCookieFromSignIn: 'jane' },
      stored: { status: 200, clearsCookie: false, userOfTheCookieFromSignIn: 401 },
    });
  });

  it('`sign_in` with a stored session: signing in replaces the session ID', async () => {
    const server = await start(SIGN_IN_AS_INSTANCE, { memory: {} });
    const first = await server.signIn('jane');
    const second = await server.signIn('jane', { cookie: first.cookie });
    expect({
      newCookie: first.cookie !== second.cookie,
      previous: await server.currentUser({ cookie: first.cookie }),
      current: await server.currentUser({ cookie: second.cookie }),
    }).toEqual({ newCookie: true, previous: 401, current: 'jane' });
  });

  it('`none`: serves every request as the instance identity, ignores credentials, and has no sign-in', async () => {
    const server = await start('none');
    expect({
      user: await server.currentUser(basic('jane')),
      query: await server.query(basic('mallory')),
      signIn: (await server.signIn('jane')).status,
    }).toEqual({
      user: 'svc',
      query: { status: 200, statements: [{ user: 'svc', statement: 'SELECT 7' }] },
      signIn: 403,
    });
  });

  it('`sign_in` as the instance with `verify: sign_in`: checks the credentials at sign-in only, and queries as the instance identity', async () => {
    const server = await start(SIGN_IN_AS_INSTANCE);
    const withoutLogin = await server.query(basic('jane'));
    const rejected = await server.signIn('mallory');
    const session = await server.signIn('jane');
    expect({
      withoutLogin,
      rejected: [rejected.status, rejected.statements],
      signIn: [session.status, session.maxAge, session.statements],
      user: await server.currentUser({ cookie: session.cookie }),
      query: await server.query({ cookie: session.cookie }),
    }).toEqual({
      withoutLogin: { status: 401, statements: [] },
      rejected: [401, [{ user: 'mallory', statement: CHECK }]],
      signIn: [200, ['3600'], [{ user: 'jane', statement: CHECK }]],
      user: 'jane',
      query: { status: 200, statements: [{ user: 'svc', statement: 'SELECT 7' }] },
    });
  });

  it('`sign_in` as the instance: checks the session on every request by default', async () => {
    const server = await start({ sign_in: { run_as: 'instance' } });
    const { cookie } = await server.signIn('jane');
    expect(await server.query({ cookie })).toEqual({
      status: 200,
      statements: [
        { user: 'jane', statement: CHECK },
        { user: 'svc', statement: 'SELECT 7' },
      ],
    });
  });

  it('`basic` as the instance: checks the header on every request, and runs nothing for rejected credentials', async () => {
    const server = await start({ basic: { run_as: 'instance' } });
    expect({
      accepted: await server.query(basic('jane')),
      rejected: await server.query(basic('mallory')),
      withoutHeader: await server.query(),
      signIn: (await server.signIn('jane')).status,
    }).toEqual({
      accepted: {
        status: 200,
        statements: [
          { user: 'jane', statement: CHECK },
          { user: 'svc', statement: 'SELECT 7' },
        ],
      },
      rejected: { status: 401, statements: [{ user: 'mallory', statement: CHECK }] },
      withoutHeader: { status: 401, statements: [] },
      signIn: 403,
    });
  });

  it("`sign_in` as the user with `verify: sign_in`: queries with the session's credentials, without a separate check", async () => {
    const server = await start({ sign_in: { run_as: 'user', verify: 'sign_in' } });
    const { cookie } = await server.signIn('jane');
    expect({
      session: await server.query({ cookie }),
      header: await server.query(basic('jane')),
    }).toEqual({
      session: { status: 200, statements: [{ user: 'jane', statement: 'SELECT 7' }] },
      header: { status: 401, statements: [] },
    });
  });

  it('`sign_in` as the user: checks the session before every request by default', async () => {
    const server = await start({ sign_in: { run_as: 'user' } });
    const { cookie } = await server.signIn('jane');
    expect(await server.query({ cookie })).toEqual({
      status: 200,
      statements: [
        { user: 'jane', statement: CHECK },
        { user: 'jane', statement: 'SELECT 7' },
      ],
    });
  });

  it('`basic` as the user: checks the header before every route except the query proxy', async () => {
    const server = await start({ basic: { run_as: 'user' } });
    const accepted = { status: 200, statements: [{ user: 'jane', statement: CHECK }] };
    const rejected = { status: 401, statements: [{ user: 'mallory', statement: CHECK }] };
    expect({
      currentUser: [
        await server.get('/internal/auth/current_user', basic('jane')),
        await server.get('/internal/auth/current_user', basic('mallory')),
      ],
      head: [
        await server.get('/internal/deployment/head', basic('jane')),
        await server.get('/internal/deployment/head', basic('mallory')),
      ],
      context: [
        await server.get('/internal/auth/context', basic('jane')),
        await server.get('/internal/auth/context', basic('mallory')),
      ],
      agent: [
        await server.get('/internal/agent/sessions', basic('jane')),
        await server.get('/internal/agent/sessions', basic('mallory')),
        await server.get('/internal/agent/sessions'),
      ],
      // The accepted change stream stays open, so this request checks only the refusal.
      changes: await server.get('/internal/working_directory/changes', basic('mallory')),
      query: await server.query(basic('jane')),
    }).toEqual({
      currentUser: [accepted, rejected],
      head: [accepted, rejected],
      context: [accepted, rejected],
      // The test server has no agent, so the `jane` request answers 501.
      agent: [{ ...accepted, status: 501 }, rejected, { status: 401, statements: [] }],
      changes: rejected,
      // ClickHouse checks the credentials of a query, so the server sends no separate check.
      query: { status: 200, statements: [{ user: 'jane', statement: 'SELECT 7' }] },
    });
  });

  it('`sign_in` as the user with `verify: sign_in`: reads the head for a session without a check', async () => {
    const server = await start({ sign_in: { run_as: 'user', verify: 'sign_in' } });
    const { cookie } = await server.signIn('jane');
    expect(await server.get('/internal/deployment/head', { cookie })).toEqual({
      status: 200,
      statements: [],
    });
  });

  it('`sign_in` and `basic`: a Basic header takes precedence over the session', async () => {
    const server = await start([
      { sign_in: { run_as: 'user', verify: 'sign_in' } },
      { basic: { run_as: 'user' } },
    ]);
    const { cookie } = await server.signIn('jane');
    expect(await server.query({ cookie, ...basic('bob') })).toEqual({
      status: 200,
      statements: [{ user: 'bob', statement: 'SELECT 7' }],
    });
  });
});
