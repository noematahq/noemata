import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { which } from './which.ts';

/** Two synthetic `PATH` directories, with `tool` in both and `only-later` in the second. */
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

describe('which', () => {
  it('resolves to the first PATH entry that holds the executable', async () => {
    await expect(which('tool', { PATH: path })).resolves.toBe(join(first, 'tool'));
  });

  it('keeps searching later PATH entries', async () => {
    await expect(which('only-later', { PATH: path })).resolves.toBe(join(second, 'only-later'));
  });

  it('returns undefined when nothing on PATH matches', async () => {
    await expect(which('absent', { PATH: path })).resolves.toBeUndefined();
  });

  it('returns undefined for an empty PATH', async () => {
    await expect(which('tool', {})).resolves.toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('ignores a file without the executable bit', async () => {
    await expect(which('not-executable', { PATH: path })).resolves.toBeUndefined();
  });

  // `X_OK` also succeeds for searchable directories. `which` requires a regular file.
  it('ignores a directory that shares the binary name', async () => {
    await expect(which('subdir', { PATH: path })).resolves.toBeUndefined();
  });

  it('accepts a path instead of a bare name', async () => {
    await expect(which(join(first, 'tool'), {})).resolves.toBe(join(first, 'tool'));
  });

  it('returns undefined for a path that is not executable', async () => {
    await expect(which(join(root, 'missing', 'tool'), {})).resolves.toBeUndefined();
  });
});
