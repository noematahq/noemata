import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { detectDevelopmentContext } from './development_context.ts';
import { getWorktreePortOffset } from './worktree.ts';

let directory: string;
let main: string;
let linked: string;
let archive: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'development-context-'));
  main = join(directory, 'main');
  linked = join(directory, 'task', 'checkout');
  archive = join(directory, 'archive');
  for (const root of [main, archive]) {
    mkdirSync(join(root, 'apps/cli/src'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'noemata-monorepo' }));
  }
  git(main, 'init', '--initial-branch=main');
  git(main, 'add', 'package.json');
  git(main, 'commit', '-m', 'Create source fixture');
  git(main, 'worktree', 'add', '--detach', linked, 'HEAD');
  mkdirSync(join(linked, 'apps/cli/src'), { recursive: true });
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));
beforeEach(() => vi.stubEnv('NOEMATA_WORKTREE_OFFSET', ''));
afterEach(() => vi.unstubAllEnvs());

describe('detectDevelopmentContext', () => {
  it('uses the source checkout independently of cwd and root overrides', () => {
    vi.stubEnv('NOEMATA_ROOT_DIR', linked);
    expect(detectDevelopmentContext(join(main, 'apps/cli/src'))).toEqual({
      rootDir: main,
      worktreeName: null,
      portOffset: 0,
    });
  });

  it('detects a linked worktree despite ambient Git routing variables', () => {
    vi.stubEnv('GIT_DIR', join(main, '.git'));
    vi.stubEnv('GIT_WORK_TREE', main);
    expect(detectDevelopmentContext(join(linked, 'apps/cli/src'))).toEqual({
      rootDir: linked,
      worktreeName: 'checkout',
      portOffset: getWorktreePortOffset('checkout'),
    });
  });

  it('uses distinct Git names for checkouts with the same directory basename', () => {
    const second = join(directory, 'second-task', 'checkout');
    git(main, 'worktree', 'add', '--detach', second, 'HEAD');
    expect(detectDevelopmentContext(second)).toEqual({
      rootDir: second,
      worktreeName: 'checkout1',
      portOffset: getWorktreePortOffset('checkout1'),
    });
  });

  it('exposes a source archive without claiming a linked worktree', () => {
    expect(detectDevelopmentContext(archive)).toEqual({
      rootDir: archive,
      worktreeName: null,
      portOffset: 0,
    });
  });

  it('honors an explicit offset without changing the checkout identity', () => {
    vi.stubEnv('NOEMATA_WORKTREE_OFFSET', '23');
    expect(detectDevelopmentContext(linked)).toEqual({
      rootDir: linked,
      worktreeName: 'checkout',
      portOffset: 23,
    });
  });

  it('rejects an invalid offset', () => {
    vi.stubEnv('NOEMATA_WORKTREE_OFFSET', '65');
    expect(() => detectDevelopmentContext(linked)).toThrow('NOEMATA_WORKTREE_OFFSET');
  });

  it('returns null outside the monorepo and for a published entry point', () => {
    vi.stubEnv('NOEMATA_ROOT_DIR', main);
    expect(detectDevelopmentContext(directory)).toBeNull();
    expect(detectDevelopmentContext(null)).toBeNull();
  });
});
