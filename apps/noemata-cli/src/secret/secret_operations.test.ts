import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import { withHash, textContents } from '@noemata/cwd/file_system';
import { createLocalCredentialStores } from '@noemata/deployment/secrets/create_local_credential_stores.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { TEST_VIEW_DIALECT } from '@noemata/frames/shared/testing/test_view_dialect.ts';
import { readSecretDeclaration, secretCommandPath } from './secret_declarations.ts';
import { selectedSecretRevision, setSecret } from './secret_operations.ts';
import { SecretCommandError } from './secret_command_error.ts';
import { secretDependents } from './secret_dependents.ts';

let root: string;
let lifetime: AbortController;
let files: HostWorkingDirectory;
const path = '@frames/slack.secret.json';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'noemata-secret-cli-'));
  lifetime = new AbortController();
  files = new HostWorkingDirectory({ cwd: root });
});
afterEach(async () => {
  lifetime.abort();
  await rm(root, { recursive: true, force: true });
});

it('stages revisions, preserves metadata, and keeps previous revisions usable', async () => {
  const signal = lifetime.signal;
  const { shared: store } = await createLocalCredentialStores(
    { projectDir: root, deployment: 'test' },
    signal,
  );
  await files.write(
    {
      ...withHash({
        path,
        contents: {
          string: JSON.stringify({
            description: 'Slack',
            source: { env: { name: 'NOEMATA_SECRET_SLACK' } },
          }),
        },
      }),
      condition: { ifAbsent: {} },
    },
    signal,
  );
  const stored = [];
  for (const value of ['first-token', 'second-token']) {
    stored.push(
      await setSecret({
        files,
        store,
        path,
        previous: await readSecretDeclaration(files, path, signal),
        value,
        signal,
      }),
    );
  }
  const [first, second] = stored.map((reference) => reference.revision);
  expect({
    generated: stored.every((reference) => /^r-[0-9a-f-]{36}$/.test(reference.revision)),
    distinct: first !== second,
    declaration: (await readSecretDeclaration(files, path, signal))?.definition,
    values: await Promise.all(stored.map((reference) => store.read(reference, signal))),
  }).toEqual({
    generated: true,
    distinct: true,
    declaration: { description: 'Slack', source: { managed: { revision: second } } },
    values: ['first-token', 'second-token'],
  });
  expect(textContents((await files.read({ path }, signal)).contents)).not.toContain('token');
  expect(await selectedSecretRevision(files, path, null, signal)).toBe(second);
});

it('stores the revision that the declaration selects when the store holds no record of it', async () => {
  const signal = lifetime.signal;
  const { shared: store } = await createLocalCredentialStores(
    { projectDir: root, deployment: 'test' },
    signal,
  );
  await files.write(
    {
      ...withHash({
        path,
        contents: { string: '{"source":{"managed":{"revision":"r-published"}}}' },
      }),
      condition: { ifAbsent: {} },
    },
    signal,
  );
  const previous = await readSecretDeclaration(files, path, signal);
  const reference = await setSecret({ files, store, path, previous, value: 'token', signal });
  expect({ reference, value: await store.read(reference, signal) }).toEqual({
    reference: { path, revision: 'r-published' },
    value: 'token',
  });
});

it('reports the staged revision after a conflicting declaration edit', async () => {
  const signal = lifetime.signal;
  const { shared: store } = await createLocalCredentialStores(
    { projectDir: root, deployment: 'test' },
    signal,
  );
  await files.write(
    {
      ...withHash({ path, contents: { string: '{"source":{"managed":{"revision":"other"}}}' } }),
      condition: { ifAbsent: {} },
    },
    signal,
  );
  const error = await setSecret({
    files,
    store,
    path,
    previous: null,
    value: 'private-token',
    signal,
  }).catch((caught: unknown) => caught);
  const orphan = /revision (r-[0-9a-f-]+), but/.exec(String(error))?.[1];
  if (orphan === undefined) {
    throw new Error(`Expected the staged revision in the error, got ${String(error)}`);
  }
  expect(await store.read({ path, revision: orphan }, signal)).toBe('private-token');
  expect(await selectedSecretRevision(files, path, null, signal)).toBe('other');
  expect(await selectedSecretRevision(files, path, orphan, signal)).toBe(orphan);
});

it('rejects invalid declarations without disclosing their contents', async () => {
  const signal = lifetime.signal;
  await files.write(
    {
      ...withHash({ path, contents: { string: '{"password":"accidental-secret"}' } }),
      condition: { ifAbsent: {} },
    },
    signal,
  );
  await expect(readSecretDeclaration(files, path, signal)).rejects.toEqual(
    new SecretCommandError(
      `Invalid secret declaration at ${path}. Fix its schema before continuing; contents were not printed.`,
    ),
  );
});

it.each([
  '../outside.secret.json',
  '@frames/../outside.secret.json',
  '@frames/other.txt',
  '@frames/@other/token.secret.json',
])('rejects a path outside the secret namespace: %s', (path) => {
  expect(() => secretCommandPath(path)).toThrow(SecretCommandError);
});

it('reports template-resolved workflow references from the checkout', async () => {
  const signal = lifetime.signal;
  const documents = {
    [path]: { source: { managed: { revision: 'r1' } } },
    '@frames/send.workflows.json': {
      workflows: {
        send: {
          title: 'Send',
          enabled: true,
          schedule: false,
          execute: { steps: [{ '@expr/use': './send.templates.json#secret' }] },
        },
      },
    },
    '@frames/send.templates.json': {
      templates: {
        expressions: { secret: { reference: { '@expr/secret': './slack.secret.json' } } },
      },
    },
  };
  await Promise.all(
    Object.entries(documents).map(([path, value]) =>
      files.write(
        {
          ...withHash({ path, contents: { string: JSON.stringify(value) } }),
          condition: { ifAbsent: {} },
        },
        signal,
      ),
    ),
  );
  const result = await secretDependents(
    root,
    path,
    TEST_VIEW_DIALECT,
    statusCredentialClient(async (declarations) => declarations.map(() => 'unavailable')),
    signal,
  );
  expect(result.incomplete).toBe(false);
  expect(result.workflows).toHaveLength(1);
  expect(result.workflows[0]).toContain('send');
});
