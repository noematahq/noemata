// @vitest-environment happy-dom
import ky from 'ky';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from '@noemata/api-client/create_client.ts';
import type { APISpec } from '@noemata/specs/api/api.ts';
import { MAX_CREDENTIAL_STATUS_DECLARATIONS } from '@noemata/specs/api/secrets/secret_specs.ts';
import { httpCredentialClient } from './http_credential_client.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => {
  lifetime.abort();
  vi.unstubAllGlobals();
});

it('reads the statuses of all declarations in one request', async () => {
  const requests: unknown[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    requests.push({ path: new URL(request.url).pathname, body: await request.json() });
    return Response.json({ statuses: ['available', 'missing'] });
  });
  const declarations = [
    { path: '@frames/slack.secret.json', source: { managed: { revision: 'r2' } } },
    { path: '@frames/github.secret.json', source: { env: { name: 'NOEMATA_SECRET_GITHUB' } } },
  ];
  const statuses = await httpCredentialClient(createClient<APISpec>(ky.create())).statuses(
    declarations,
    lifetime.signal,
  );
  expect({ statuses, requests }).toEqual({
    statuses: ['available', 'missing'],
    requests: [{ path: '/internal/secrets/status', body: { declarations } }],
  });
});

it('splits declarations beyond the request limit into batches, and keeps their order', async () => {
  const sizes: number[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const { declarations } = (await request.json()) as {
      declarations: { source: { managed: { revision: string } } }[];
    };
    sizes.push(declarations.length);
    return Response.json({
      statuses: declarations.map(({ source }) => statusOf(source.managed.revision)),
    });
  });
  const references = Array.from(
    { length: MAX_CREDENTIAL_STATUS_DECLARATIONS * 2 + 1 },
    (_, index) => ({
      path: `@frames/s${index}.secret.json`,
      source: { managed: { revision: `r${index}` } },
    }),
  );
  const statuses = await httpCredentialClient(createClient<APISpec>(ky.create())).statuses(
    references,
    lifetime.signal,
  );
  expect({ sizes: sizes.sort((a, b) => b - a), ordered: statuses.join() }).toEqual({
    sizes: [MAX_CREDENTIAL_STATUS_DECLARATIONS, MAX_CREDENTIAL_STATUS_DECLARATIONS, 1],
    ordered: references.map(({ source }) => statusOf(source.managed.revision)).join(),
  });
});

/** A status that depends on the revision, so a reordered batch changes the result. */
function statusOf(revision: string): string {
  return ['available', 'missing', 'deleted'][Number(revision.slice(1)) % 3]!;
}

it('aborts the other batches when one request fails', async () => {
  const aborted: boolean[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    const { declarations } = (await request.json()) as { declarations: unknown[] };
    if (declarations.length === 1) {
      return Response.json({ error: 'unavailable' }, { status: 500 });
    }
    return new Promise<Response>((_resolve, reject) => {
      request.signal.addEventListener('abort', () => {
        aborted.push(true);
        reject(request.signal.reason);
      });
    });
  });
  const references = Array.from({ length: MAX_CREDENTIAL_STATUS_DECLARATIONS + 1 }, (_, index) => ({
    path: `@frames/s${index}.secret.json`,
    source: { managed: { revision: `r${index}` } },
  }));
  await expect(
    httpCredentialClient(createClient<APISpec>(ky.create())).statuses(references, lifetime.signal),
  ).rejects.toThrow();
  await expect.poll(() => aborted).toEqual([true]);
});
