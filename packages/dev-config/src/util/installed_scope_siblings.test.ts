import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { installedScopeSiblings } from './installed_scope_siblings.ts';

describe('installedScopeSiblings', () => {
  const root = mkdtempSync(join(tmpdir(), 'installed-scope-siblings-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  /** Writes a package into the pnpm store layout and links `dependencies` beside it. */
  function writeStorePackage(
    name: string,
    version: string,
    dependencies: Record<string, string>,
  ): string {
    const dir = join(root, 'store', `${name.replace('/', '+')}@${version}`, 'node_modules', name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version, dependencies }));
    return dir;
  }

  function link(target: string, path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path);
  }

  it('returns the installed versions of same-scope dependencies, transitively', () => {
    const core = writeStorePackage('@pi/core', '1.1.0', { leftpad: '^1.0.0' });
    const ai = writeStorePackage('@pi/ai', '1.1.0', { '@pi/core': '^1.1.0' });
    const agent = writeStorePackage('@pi/agent', '1.1.0', {
      '@pi/ai': '^1.1.0',
      '@other/tool': '^2.0.0',
    });
    link(core, join(dirname(dirname(ai)), '@pi/core'));
    link(ai, join(dirname(dirname(agent)), '@pi/ai'));
    const app = join(root, 'app');
    link(agent, join(app, 'node_modules/@pi/agent'));

    expect(installedScopeSiblings('@pi/agent', app)).toEqual({
      '@pi/ai': '1.1.0',
      '@pi/core': '1.1.0',
    });
  });
});
