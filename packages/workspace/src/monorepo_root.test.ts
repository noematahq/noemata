import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findMonorepoRoot, isMonorepoRoot } from './monorepo_root.ts';

/** Resolve the repository root from this test file, independently of the code under test. */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Where pnpm's virtual store puts an installed `noemata`, relative to the consumer's root. */
const INSTALLED_DIR = 'node_modules/.pnpm/noemata@0.0.1/node_modules/noemata';

describe('monorepo root', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-monorepo-root-'));
  });

  afterEach(async () => {
    await fsp.rm(dir, { recursive: true, force: true });
  });

  it('recognizes the checked-out monorepo root', () => {
    expect(isMonorepoRoot(REPO_ROOT)).toBe(true);
    expect(findMonorepoRoot(path.join(REPO_ROOT, 'packages/workspace/src'))).toBe(REPO_ROOT);
  });

  it('rejects a directory with no package.json', () => {
    expect(isMonorepoRoot(dir)).toBe(false);
    expect(findMonorepoRoot(dir)).toBe(null);
  });

  it('rejects a pnpm workspace that is not ours', async () => {
    // pnpm 11 also writes this file into consumer projects with `allowBuilds` entries.
    await fsp.writeFile(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');
    await fsp.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'my-app' }));

    expect(isMonorepoRoot(dir)).toBe(false);
    expect(findMonorepoRoot(dir)).toBe(null);
    // The regression: walking up from an installed `noemata` reaches this root,
    // which the marker made look like ours.
    expect(findMonorepoRoot(path.join(dir, INSTALLED_DIR))).toBe(null);
  });

  it('rejects a malformed package.json', async () => {
    await fsp.writeFile(path.join(dir, 'package.json'), '{ not json');

    expect(isMonorepoRoot(dir)).toBe(false);
  });
});
