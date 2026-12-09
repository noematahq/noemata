import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import { basicAuthorization } from '../util/basic_authorization.ts';
import { parseSetCookieHeaders, resolveBrowserAuthentication } from './browser_authentication.ts';

describe('parseSetCookieHeaders', () => {
  it('reads the name and value, dropping the attributes', () => {
    expect(parseSetCookieHeaders(['nmt_stl=abc123; Path=/; HttpOnly; SameSite=Lax'])).toEqual([
      { name: 'nmt_stl', value: 'abc123' },
    ]);
  });

  it('keeps `=` inside the value, which base64 padding produces', () => {
    expect(parseSetCookieHeaders(['nmt_stl=YWJj%3D%3D=; Path=/'])).toEqual([
      { name: 'nmt_stl', value: 'YWJj%3D%3D=' },
    ]);
  });

  it('drops a header carrying no `=`, which is not a cookie', () => {
    // Slicing on the `-1` would truncate the name and hand the whole string
    // back as the value, and that pair would be injected into the browser.
    expect(parseSetCookieHeaders(['notacookie'])).toEqual([]);
  });

  it('drops a header whose name is empty', () => {
    expect(parseSetCookieHeaders(['=orphan; Path=/'])).toEqual([]);
  });

  it('reads every cookie the server set', () => {
    expect(parseSetCookieHeaders(['a=1; Path=/', 'b=2; HttpOnly'])).toEqual([
      { name: 'a', value: '1' },
      { name: 'b', value: '2' },
    ]);
  });
});

describe('resolveBrowserAuthentication', () => {
  const JANE = { username: 'jane', password: 'secret' };
  const servers: Server[] = [];

  afterAll(async () => {
    await Promise.all(
      servers.map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))),
    );
  });

  /**
   * Starts a server that answers the two routes the function requests, as a
   * Noemata server with `methods` enabled does for the credentials of `jane`.
   */
  async function start(methods: { signin?: boolean; basic?: boolean }): Promise<string> {
    const accepted = basicAuthorization(JANE);
    const server = createServer((request, response) => {
      const header = methods.basic === true && request.headers.authorization === accepted;
      if (request.url === '/internal/auth/context') {
        const open = methods.signin !== true && methods.basic !== true;
        response.writeHead(open || header ? 200 : 401).end('{}');
        return;
      }
      if (methods.signin !== true) {
        response.writeHead(403).end('{}');
        return;
      }
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on('end', () => {
        const signedIn = JSON.parse(body).basic.password === JANE.password;
        response
          .writeHead(signedIn ? 200 : 401, signedIn ? { 'set-cookie': 'nmt_stl=abc; Path=/' } : {})
          .end('{}');
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const signal = new AbortController().signal;

  it('needs nothing on a server without a login, signs in where it can, and falls back to the Basic header', async () => {
    const resolve = async (methods: Parameters<typeof start>[0], auth: typeof JANE | null) =>
      resolveBrowserAuthentication({ serverUrl: await start(methods), auth, signal });
    expect({
      none: await resolve({}, JANE),
      signin: await resolve({ signin: true }, JANE),
      both: await resolve({ signin: true, basic: true }, JANE),
      basic: await resolve({ basic: true }, JANE),
      'no credentials': await resolve({ signin: true }, null),
    }).toEqual({
      none: { none: {} },
      signin: { cookies: [{ name: 'nmt_stl', value: 'abc' }] },
      both: { cookies: [{ name: 'nmt_stl', value: 'abc' }] },
      basic: { basic: JANE },
      'no credentials': { none: {} },
    });
  });

  it('names the credentials when the server accepts them neither way', async () => {
    const wrong = { username: 'jane', password: 'nope' };
    const attempts = await Promise.allSettled([
      resolveBrowserAuthentication({
        serverUrl: await start({ signin: true }),
        auth: wrong,
        signal,
      }),
      resolveBrowserAuthentication({
        serverUrl: await start({ basic: true }),
        auth: wrong,
        signal,
      }),
    ]);
    expect(
      attempts.map((attempt) =>
        attempt.status === 'rejected' ? String(attempt.reason.message).replace(/:\d+/, '') : 'ok',
      ),
    ).toEqual([
      'Could not authenticate against http://127.0.0.1 as `jane` (HTTP 401). Check NOEMATA_USERNAME / NOEMATA_PASSWORD.',
      'Could not authenticate against http://127.0.0.1 as `jane` (HTTP 403). Check NOEMATA_USERNAME / NOEMATA_PASSWORD.',
    ]);
  });
});
