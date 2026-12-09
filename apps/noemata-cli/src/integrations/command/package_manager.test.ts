import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { detectPackageManager, ensurePackageJSON } from './package_manager.ts';

describe('detectPackageManager', () => {
  let root: string;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-pm-'));
    await fsp.mkdir(path.join(root, 'project'));
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('defaults to npm without a lockfile', async () => {
    expect(await detectPackageManager(path.join(root, 'project'))).toBe('npm');
  });

  it.each([
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['package-lock.json', 'npm'],
  ])('reads %s as %s, also from a parent directory', async (lockfile, manager) => {
    await fsp.writeFile(path.join(root, lockfile), '');
    expect(await detectPackageManager(path.join(root, 'project'))).toBe(manager);
  });
});

describe('ensurePackageJSON', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-pkgjson-'));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('creates a private package.json once and leaves an existing one alone', async () => {
    expect(await ensurePackageJSON(dir)).toBe(true);
    expect(JSON.parse(await fsp.readFile(path.join(dir, 'package.json'), 'utf-8'))).toEqual({
      private: true,
    });
    await fsp.writeFile(path.join(dir, 'package.json'), '{"name":"mine"}');
    expect(await ensurePackageJSON(dir)).toBe(false);
    expect(await fsp.readFile(path.join(dir, 'package.json'), 'utf-8')).toBe('{"name":"mine"}');
  });
});
