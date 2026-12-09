import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { resolveProjectPackageDir } from './package_dir.ts';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it('imports a linked TypeScript integration from its checkout', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'noemata-linked-integration-'));
  directories.push(root);
  const source = path.join(root, 'source');
  const project = path.join(root, 'project');
  await Promise.all([
    mkdir(source, { recursive: true }),
    mkdir(path.join(project, 'node_modules'), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(path.join(source, 'package.json'), '{"type":"module"}'),
    writeFile(path.join(source, 'index.ts'), 'export const value: string = "linked";'),
    symlink(source, path.join(project, 'node_modules', 'linked-integration'), 'dir'),
  ]);

  const resolved = resolveProjectPackageDir(project, 'linked-integration');
  expect(resolved).toBe(realpathSync(source));
  const loaded: { value: string } = await import(
    pathToFileURL(path.join(resolved!, 'index.ts')).href
  );
  expect(loaded.value).toBe('linked');
});
