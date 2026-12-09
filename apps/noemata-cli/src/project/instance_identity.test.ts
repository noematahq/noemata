import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InvalidInstanceIdentityError } from '@noemata/workspace/instance_identity_errors.ts';
import { MissingInstanceIdentityError } from './instance_identity_errors.ts';
import {
  ensureInstanceIdentity,
  readInstanceIdentity,
  INSTANCE_IDENTITY_FILE,
} from './instance_identity.ts';

describe('installation identity', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'noemata-identity-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('publishes one complete identity under concurrent initialization and preserves it', async () => {
    const ids = await Promise.all(Array.from({ length: 24 }, () => ensureInstanceIdentity(root)));
    const stored = JSON.parse(await readFile(join(root, INSTANCE_IDENTITY_FILE), 'utf8'));
    expect(new Set(ids)).toEqual(new Set([stored.instance_id]));
    expect(stored.instance_id).toMatch(/^[a-z]+-[a-z]+-[a-f0-9]{12}$/);
    expect((await stat(join(root, INSTANCE_IDENTITY_FILE))).mode & 0o777).toBe(0o600);
    await writeFile(join(root, 'noemata.json'), '{"fs":{"local":{}}}');
    expect(await ensureInstanceIdentity(root)).toBe(stored.instance_id);
    expect((await readdir(root)).sort()).toEqual(['.data', 'noemata.json']);
  });

  it('requires initialization for read-only commands without creating files', async () => {
    await expect(readInstanceIdentity(root)).rejects.toBeInstanceOf(MissingInstanceIdentityError);
    expect(await readdir(root)).toEqual([]);
    const id = await ensureInstanceIdentity(root);
    expect(await readInstanceIdentity(root)).toBe(id);
  });

  it('gives independent checkouts distinct identities', async () => {
    const ids = await Promise.all(
      ['first', 'second'].map((dir) => ensureInstanceIdentity(join(root, dir))),
    );
    expect(ids[0]).not.toBe(ids[1]);
  });

  it.each(['{', '{}', '{"instance_id":"unsafe/name"}', '{"instance_id":"quiet_cedar"}'])(
    'refuses to replace a malformed identity: %s',
    async (contents) => {
      const file = join(root, INSTANCE_IDENTITY_FILE);
      await mkdir(join(root, '.data'), { recursive: true });
      await writeFile(file, contents);
      await expect(ensureInstanceIdentity(root)).rejects.toBeInstanceOf(
        InvalidInstanceIdentityError,
      );
      expect(await readFile(file, 'utf8')).toBe(contents);
    },
  );
});
