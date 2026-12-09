import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { whichBinary } from './which.ts';

/**
 * Two directories on a synthetic `PATH`, each holding a `tool` — the second
 * also holds `only-later`, so the tests can tell "first match wins" from "found
 * something".
 */
let first: string;
let second: string;
let path: string;
let root: string;

async function writeExecutable(dir: string, name: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, '#!/bin/sh\n');
  await chmod(file, 0o755);
  return file;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'noemata-which-'));
  first = join(root, 'first');
  second = join(root, 'second');
  await Promise.all([mkdir(first), mkdir(second)]);
  await Promise.all([
    writeExecutable(first, 'tool'),
    writeExecutable(second, 'tool'),
    writeExecutable(second, 'only-later'),
    writeFile(join(first, 'not-executable'), 'plain\n'),
    mkdir(join(first, 'subdir')),
  ]);
  path = [first, second].join(delimiter);
});

afterAll(async () => {
  const { rm } = await import('node:fs/promises');
  await rm(root, { recursive: true, force: true });
});

describe('whichBinary', () => {
  it('resolves to the first PATH entry that holds the executable', async () => {
    await expect(whichBinary('tool', { PATH: path })).resolves.toBe(join(first, 'tool'));
  });

  it('keeps searching later PATH entries', async () => {
    await expect(whichBinary('only-later', { PATH: path })).resolves.toBe(
      join(second, 'only-later'),
    );
  });

  it('returns null when nothing on PATH matches', async () => {
    await expect(whichBinary('absent', { PATH: path })).resolves.toBeNull();
  });

  it('returns null for an empty PATH', async () => {
    await expect(whichBinary('tool', {})).resolves.toBeNull();
  });

  it.skipIf(process.platform === 'win32')('ignores a file without the executable bit', async () => {
    await expect(whichBinary('not-executable', { PATH: path })).resolves.toBeNull();
  });

  // A directory carries execute (search) permission, so an access check alone
  // reports one as the binary. `which` looks for a regular file.
  it('ignores a directory that shares the binary name', async () => {
    await expect(whichBinary('subdir', { PATH: path })).resolves.toBeNull();
  });

  it('accepts a path instead of a bare name', async () => {
    await expect(whichBinary(join(first, 'tool'), {})).resolves.toBe(join(first, 'tool'));
  });

  it('returns null for a path that is not executable', async () => {
    await expect(whichBinary(join(root, 'missing', 'tool'), {})).resolves.toBeNull();
  });
});
