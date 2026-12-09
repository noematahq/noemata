import { describe, expect, it } from 'vitest';
import type { ResolvedAuthentication } from '@noemata/app-config/config/api/authentication_config.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import {
  resolveRequestAccess,
  resolveRequestIdentity,
  sessionUserFor,
  type RequestIdentity,
  type SessionUser,
} from './request_identity.ts';

const INSTANCE_IDENTITY: BasicAuth = { username: 'svc', password: 'svc-secret' };
const HEADER: BasicAuth = { username: 'alice', password: 'header-pw' };
const SESSION: SessionUser = { username: 'bob', password: 'session-pw' };
const SESSION_WITHOUT_PASSWORD: SessionUser = { username: 'bob', password: null };

type SignIn = NonNullable<ResolvedAuthentication['sign_in']>;

/** The four settings of `sign_in`, keyed `run_as, verify`. */
const signIns: Record<string, SignIn> = {
  'user, every_request': { run_as: 'user', verify: 'every_request' },
  'user, sign_in': { run_as: 'user', verify: 'sign_in' },
  'instance, every_request': { run_as: 'instance', verify: 'every_request' },
  'instance, sign_in': { run_as: 'instance', verify: 'sign_in' },
};

/** `username via method`, with `+credentials` when the request supplied a password. */
function describeIdentity(identity: RequestIdentity | null): string {
  if (identity === null) {
    return 'no user';
  }
  const { username, method, credentials } = identity;
  return `${username} via ${method}${credentials ? '+credentials' : ''}`;
}

describe('resolveRequestIdentity', () => {
  it('counts a header only with `basic`, a session only with `sign_in`, and prefers the header', () => {
    const signIn = signIns['user, sign_in']!;
    const authentications: Record<string, ResolvedAuthentication> = {
      none: {},
      sign_in: { sign_in: signIn },
      basic: { basic: { run_as: 'user' } },
      both: { sign_in: signIn, basic: { run_as: 'user' } },
    };
    const requests = {
      'header and session': { headerAuth: HEADER, sessionUser: SESSION },
      'header only': { headerAuth: HEADER, sessionUser: null },
      'session only': { headerAuth: null, sessionUser: SESSION },
      'session without password': { headerAuth: null, sessionUser: SESSION_WITHOUT_PASSWORD },
      neither: { headerAuth: null, sessionUser: null },
    };
    expect(
      Object.fromEntries(
        Object.entries(authentications).map(([name, authentication]) => [
          name,
          Object.fromEntries(
            Object.entries(requests).map(([request, sources]) => [
              request,
              describeIdentity(
                resolveRequestIdentity({
                  authentication,
                  instanceIdentity: INSTANCE_IDENTITY,
                  ...sources,
                }),
              ),
            ]),
          ),
        ]),
      ),
    ).toEqual({
      none: {
        'header and session': 'svc via none',
        'header only': 'svc via none',
        'session only': 'svc via none',
        'session without password': 'svc via none',
        neither: 'svc via none',
      },
      sign_in: {
        'header and session': 'bob via sign_in+credentials',
        'header only': 'no user',
        'session only': 'bob via sign_in+credentials',
        'session without password': 'bob via sign_in',
        neither: 'no user',
      },
      basic: {
        'header and session': 'alice via basic+credentials',
        'header only': 'alice via basic+credentials',
        'session only': 'no user',
        'session without password': 'no user',
        neither: 'no user',
      },
      both: {
        'header and session': 'alice via basic+credentials',
        'header only': 'alice via basic+credentials',
        'session only': 'bob via sign_in+credentials',
        'session without password': 'bob via sign_in',
        neither: 'no user',
      },
    });
  });
});

/** `as <account> (<run_as>)`, with `, verified` when the server checks the credentials first. */
function describeAccess(authentication: ResolvedAuthentication, request: RequestIdentity): string {
  const access = resolveRequestAccess({
    authentication,
    instanceIdentity: INSTANCE_IDENTITY,
    request,
  });
  return access === null
    ? 'refused'
    : `as ${access.connectAs.username} (${access.runAs})${access.verify ? ', verified' : ''}`;
}

describe('resolveRequestAccess', () => {
  it('runs a request without a login as the instance identity, unchecked', () => {
    expect(describeAccess({}, { username: 'svc', method: 'none', credentials: null })).toBe(
      'as svc (instance)',
    );
  });

  it('runs a Basic request as its `run_as` says, and checks the header when the instance runs it', () => {
    const request: RequestIdentity = { username: 'alice', method: 'basic', credentials: HEADER };
    expect({
      user: describeAccess({ basic: { run_as: 'user' } }, request),
      instance: describeAccess({ basic: { run_as: 'instance' } }, request),
    }).toEqual({
      user: 'as alice (user)',
      instance: 'as svc (instance), verified',
    });
  });

  it('runs a session as its `run_as` says, and checks it on every request only with `verify: every_request`', () => {
    const requests: Record<string, RequestIdentity> = {
      'with password': {
        username: 'bob',
        method: 'sign_in',
        credentials: { username: 'bob', password: 'session-pw' },
      },
      'without password': { username: 'bob', method: 'sign_in', credentials: null },
    };
    expect(
      Object.fromEntries(
        Object.entries(signIns).map(([name, signIn]) => [
          name,
          Object.fromEntries(
            Object.entries(requests).map(([session, request]) => [
              session,
              describeAccess({ sign_in: signIn }, request),
            ]),
          ),
        ]),
      ),
    ).toEqual({
      'user, every_request': {
        'with password': 'as bob (user), verified',
        'without password': 'refused',
      },
      'user, sign_in': {
        'with password': 'as bob (user)',
        'without password': 'refused',
      },
      'instance, every_request': {
        'with password': 'as svc (instance), verified',
        'without password': 'refused',
      },
      // The only setting that needs no password after sign-in.
      'instance, sign_in': {
        'with password': 'as svc (instance)',
        'without password': 'as svc (instance)',
      },
    });
  });
});

describe('sessionUserFor', () => {
  it('keeps the password unless the instance runs the statements and the session is checked at sign-in only', () => {
    expect(
      Object.fromEntries(
        Object.entries(signIns).map(([name, signIn]) => [name, sessionUserFor(signIn, HEADER)]),
      ),
    ).toEqual({
      'user, every_request': { username: 'alice', password: 'header-pw' },
      'user, sign_in': { username: 'alice', password: 'header-pw' },
      'instance, every_request': { username: 'alice', password: 'header-pw' },
      'instance, sign_in': { username: 'alice', password: null },
    });
  });
});
