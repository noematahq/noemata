import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { DBAuthValidationError } from '@noemata/client/auth/errors.ts';
import {
  resolveAuthentication,
  type AuthenticationConfig,
} from '@noemata/app-config/config/api/authentication_config.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import type { SessionUser } from '@noemata/deployment/auth/request_identity.ts';
import { TEST_INSTANCE_IDENTITY } from '@noemata/deployment/auth/testing/test_instance_identity.ts';
import { FastifyRequestContextPlugin } from '@noemata/noemata-api/fastify/fastify_request_context_plugin.ts';
import { basicAuthHeader } from '../../testing/test_api_server.ts';
import { sendResponseError } from '../send_response_error.ts';
import { toResponseError } from '../to_response_error.ts';
import { createAuthenticationPlugin } from './create_authentication_plugin.ts';

const ALICE: SessionUser = { username: 'alice', password: 'alice-secret' };
const ALICE_WITHOUT_PASSWORD: SessionUser = { username: 'alice', password: null };

/** A header with the Basic credentials of `bob`. */
const BOB = { authorization: basicAuthHeader('bob', 'bob-secret') };

interface Deployment {
  authentication: AuthenticationConfig;
  session: SessionUser | null;
  /** Usernames whose credentials the database rejects. */
  rejected?: string[];
}

/**
 * Sends one request to a route behind the plugin and returns what the plugin
 * resolved: the user, the account that runs the request's statements, the
 * database user of its connection, and the usernames whose credentials were
 * checked, in order. `publish` makes the route call `validateCredentials`, as
 * the publish route does. `proxy` sets `databaseChecksCredentials` on the
 * route, as the ClickHouse proxy does.
 *
 * The instance carries only what the plugin reads: the database target, the
 * security settings, the active session, and a channel whose connections
 * record the credentials they were opened with.
 */
async function request(
  deployment: Deployment,
  options: { headers?: Record<string, string>; publish?: boolean; proxy?: boolean } = {},
) {
  const { authentication, session, rejected = [] } = deployment;
  const checked: string[] = [];
  const users = new WeakMap<object, string>();
  const channel = {
    as: ({ auth }: { auth: BasicAuth }) => {
      const connection = {
        auth: {
          validate: async (signal: AbortSignal) => {
            expect(signal).toBe(lifetime.signal);
            checked.push(auth.username);
            if (rejected.includes(auth.username)) {
              throw new DBAuthValidationError({ code: 'invalid_credentials' });
            }
          },
        },
      };
      users.set(connection, auth.username);
      return connection;
    },
  };

  const lifetime = new AbortController();
  const app = Fastify();
  app.addHook('onClose', async () => {
    lifetime.abort();
  });
  await app.register(FastifyRequestContextPlugin);
  app.setErrorHandler((error, _request, reply) => sendResponseError(reply, toResponseError(error)));
  app.addHook('onRequest', (incoming, _reply, done) => {
    Object.assign(incoming.context, {
      config: {
        deployment: { name: 'noemata' },
        db: { clickhouse: { hosts: 'http://ch.test:8123' } },
      },
      security: {
        authentication: resolveAuthentication(authentication),
        instanceIdentity: TEST_INSTANCE_IDENTITY.basic,
      },
      activeSession: { user: session },
      channel,
      signal: lifetime.signal,
    });
    done();
  });
  app
    .withRequestContext(createAuthenticationPlugin())
    .get(
      '/route',
      { config: options.proxy ? { databaseChecksCredentials: true } : {} },
      async (incoming) => {
        const { user, runAs, client, validateCredentials } = incoming.context;
        if (options.publish) {
          await validateCredentials();
        }
        return {
          user: user.username,
          runAs,
          asCurrentUser: users.get(client.asCurrentUser),
        };
      },
    );

  const response = await app.inject({ method: 'GET', url: '/route', headers: options.headers });
  const body: Record<string, unknown> = response.json();
  return response.statusCode === 200
    ? { ...body, checked }
    : { status: response.statusCode, code: body.code, checked };
}

describe('createAuthenticationPlugin', () => {
  describe('`authentication: none`', () => {
    it('runs every request as the instance identity, and ignores a header and a session', async () => {
      expect(await request({ authentication: 'none', session: ALICE }, { headers: BOB })).toEqual({
        user: 'svc',
        runAs: 'instance',
        asCurrentUser: 'svc',
        checked: [],
      });
    });
  });

  describe('a request without a login', () => {
    const cases: Record<string, Deployment & { headers?: Record<string, string> }> = {
      'sign_in without a session': {
        authentication: { sign_in: { run_as: 'user' } },
        session: null,
      },
      'sign_in ignores a Basic header': {
        authentication: { sign_in: { run_as: 'instance' } },
        session: null,
        headers: BOB,
      },
      'basic ignores a session': { authentication: { basic: { run_as: 'user' } }, session: ALICE },
      'a header without a username': {
        authentication: [{ sign_in: { run_as: 'instance' } }, { basic: { run_as: 'instance' } }],
        session: null,
        headers: { authorization: basicAuthHeader('', '') },
      },
      '`run_as: user` with a session that holds no password': {
        authentication: { sign_in: { run_as: 'user', verify: 'sign_in' } },
        session: ALICE_WITHOUT_PASSWORD,
      },
      '`verify: every_request` with a session that holds no password': {
        authentication: { sign_in: { run_as: 'instance', verify: 'every_request' } },
        session: ALICE_WITHOUT_PASSWORD,
      },
    };
    for (const [name, { headers, ...deployment }] of Object.entries(cases)) {
      it(`gets 401 and no credential check: ${name}`, async () => {
        expect(await request(deployment, { headers })).toEqual({
          status: 401,
          code: 'unauthorized',
          checked: [],
        });
      });
    }
  });

  describe('`run_as: user`', () => {
    it("connects with the session's credentials, and relies on the session with `verify: sign_in`", async () => {
      const authentication: AuthenticationConfig = {
        sign_in: { run_as: 'user', verify: 'sign_in' },
      };
      // The database would reject `alice`, and the plugin does not ask it.
      expect(await request({ authentication, session: ALICE, rejected: ['alice'] })).toEqual({
        user: 'alice',
        runAs: 'user',
        asCurrentUser: 'alice',
        checked: [],
      });
    });

    it('checks the session on every request by default', async () => {
      const authentication: AuthenticationConfig = { sign_in: { run_as: 'user' } };
      expect([
        await request({ authentication, session: ALICE }),
        await request({ authentication, session: ALICE, rejected: ['alice'] }),
      ]).toEqual([
        { user: 'alice', runAs: 'user', asCurrentUser: 'alice', checked: ['alice'] },
        { status: 401, code: 'unauthorized', checked: ['alice'] },
      ]);
    });

    it('prefers a Basic header over the session when both methods are enabled', async () => {
      const authentication: AuthenticationConfig = [
        { sign_in: { run_as: 'user', verify: 'sign_in' } },
        { basic: { run_as: 'user' } },
      ];
      expect(await request({ authentication, session: ALICE }, { headers: BOB })).toEqual({
        user: 'bob',
        runAs: 'user',
        asCurrentUser: 'bob',
        checked: ['bob'],
      });
    });

    it('checks a Basic header before the route runs, and answers 401 when the database rejects it', async () => {
      const deployment: Deployment = {
        authentication: { basic: { run_as: 'user' } },
        session: null,
      };
      expect([
        await request(deployment, { headers: BOB }),
        await request({ ...deployment, rejected: ['bob'] }, { headers: BOB }),
      ]).toEqual([
        { user: 'bob', runAs: 'user', asCurrentUser: 'bob', checked: ['bob'] },
        { status: 401, code: 'unauthorized', checked: ['bob'] },
      ]);
    });

    it('skips the separate check on a route with `databaseChecksCredentials`', async () => {
      const deployment: Deployment = {
        authentication: { basic: { run_as: 'user' } },
        session: null,
        rejected: ['bob'],
      };
      // The route runs statements as `bob`, so ClickHouse checks the credentials.
      expect(await request(deployment, { headers: BOB, proxy: true })).toEqual({
        user: 'bob',
        runAs: 'user',
        asCurrentUser: 'bob',
        checked: [],
      });
    });

    it('checks the credentials when a route asks, as publish does', async () => {
      const deployment: Deployment = {
        authentication: { sign_in: { run_as: 'user', verify: 'sign_in' } },
        session: ALICE,
        rejected: ['alice'],
      };
      expect(await request(deployment, { publish: true })).toEqual({
        status: 401,
        code: 'unauthorized',
        checked: ['alice'],
      });
    });
  });

  describe('`run_as: instance`', () => {
    it('relies on a session without a password with `verify: sign_in`, and connects as the instance identity', async () => {
      const deployment: Deployment = {
        authentication: { sign_in: { run_as: 'instance', verify: 'sign_in' } },
        session: ALICE_WITHOUT_PASSWORD,
      };
      expect(await request(deployment, { publish: true })).toEqual({
        user: 'alice',
        runAs: 'instance',
        asCurrentUser: 'svc',
        checked: [],
      });
    });

    it('checks a session on every request by default', async () => {
      const authentication: AuthenticationConfig = { sign_in: { run_as: 'instance' } };
      expect([
        await request({ authentication, session: ALICE }),
        await request({ authentication, session: ALICE, rejected: ['alice'] }),
      ]).toEqual([
        { user: 'alice', runAs: 'instance', asCurrentUser: 'svc', checked: ['alice'] },
        { status: 401, code: 'unauthorized', checked: ['alice'] },
      ]);
    });

    it('checks a Basic header once per request, also when a route asks again', async () => {
      const deployment: Deployment = {
        authentication: { basic: { run_as: 'instance' } },
        session: null,
      };
      expect(await request(deployment, { headers: BOB, publish: true })).toEqual({
        user: 'bob',
        runAs: 'instance',
        asCurrentUser: 'svc',
        checked: ['bob'],
      });
    });

    it('checks a Basic header even when the route sets `databaseChecksCredentials`', async () => {
      const deployment: Deployment = {
        authentication: { basic: { run_as: 'instance' } },
        session: null,
        rejected: ['bob'],
      };
      const rejected = { status: 401, code: 'unauthorized', checked: ['bob'] };
      // The route runs statements as the instance identity, so ClickHouse does not check `bob`'s credentials.
      expect([
        await request(deployment, { headers: BOB }),
        await request(deployment, { headers: BOB, proxy: true }),
      ]).toEqual([rejected, rejected]);
    });
  });

  it('applies the `run_as` of the method that identified the request', async () => {
    const authentication: AuthenticationConfig = [
      { sign_in: { run_as: 'instance', verify: 'sign_in' } },
      { basic: { run_as: 'user' } },
    ];
    expect({
      session: await request({ authentication, session: ALICE_WITHOUT_PASSWORD }),
      header: await request({ authentication, session: null }, { headers: BOB }),
    }).toEqual({
      session: { user: 'alice', runAs: 'instance', asCurrentUser: 'svc', checked: [] },
      header: { user: 'bob', runAs: 'user', asCurrentUser: 'bob', checked: ['bob'] },
    });
  });
});
