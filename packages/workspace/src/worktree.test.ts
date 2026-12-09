import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import {
  allWorktreePorts,
  getWorktreeNameForPath,
  managedWorktreeForPath,
  parseWorktreeList,
  resolveServerPort,
  SERVER_BASE_PORT,
  STORYBOOK_BASE_PORT,
  WEBSITE_BASE_PORT,
  worktreeNameFromGitDirs,
  worktreeNameFromRevParse,
  worktreePorts,
  WORKTREE_PORT_RANGE,
} from './worktree.ts';

describe('resolveServerPort', () => {
  it('uses the standard port for explicit default', () => {
    expect(resolveServerPort('default', 7)).toBe(SERVER_BASE_PORT);
  });
  it('honours a literal port verbatim', () => {
    expect(resolveServerPort(3005, 7)).toBe(3005);
    expect(resolveServerPort(8080, 7)).toBe(8080);
  });

  it("offsets 'auto' and an unset port by the given offset", () => {
    expect([resolveServerPort('auto', 7), resolveServerPort(undefined, 0)]).toEqual([
      SERVER_BASE_PORT + 7,
      SERVER_BASE_PORT,
    ]);
  });
});

describe('worktreeNameFromGitDirs', () => {
  it('uses Git’s private worktree name instead of the checkout basename', () => {
    expect(worktreeNameFromGitDirs('/repo/.git/worktrees/noemata1', '/repo/.git')).toBe('noemata1');
  });

  it('returns null for the main checkout and missing metadata', () => {
    expect(worktreeNameFromGitDirs('/repo/.git', '/repo/.git')).toBeNull();
    expect(worktreeNameFromGitDirs(null, '/repo/.git')).toBeNull();
  });
});

describe('worktreeNameFromRevParse', () => {
  it('reads the git dir and common dir from LF and CRLF output', () => {
    expect({
      linkedLF: worktreeNameFromRevParse('/repo/.git/worktrees/noemata1\n/repo/.git'),
      linkedCRLF: worktreeNameFromRevParse('C:/repo/.git/worktrees/noemata1\r\nC:/repo/.git'),
      mainCRLF: worktreeNameFromRevParse('C:/repo/.git\r\nC:/repo/.git'),
      failed: worktreeNameFromRevParse(null),
    }).toEqual({ linkedLF: 'noemata1', linkedCRLF: 'noemata1', mainCRLF: null, failed: null });
  });
});

describe('getWorktreeNameForPath', () => {
  it('names a linked worktree by its git directory and returns null for the main tree', (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'noemata-worktree-name-'));
    t.onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const repository = join(directory, 'repository');
    const linked = join(directory, 'checkout');
    git(directory, 'init', '--quiet', repository);
    git(repository, 'commit', '--quiet', '--allow-empty', '--message', 'Initial');
    git(repository, 'worktree', 'add', '--quiet', '--detach', linked);

    expect({
      main: getWorktreeNameForPath(repository),
      linked: getWorktreeNameForPath(linked),
    }).toEqual({ main: null, linked: 'checkout' });
  });

  it('ignores an ambient GIT_DIR, such as the one a pre-push hook exports', (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'noemata-no-repo-'));
    t.onTestFinished(() => {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    });
    const repository = join(directory, 'repository');
    const linked = join(directory, 'linked');
    const outside = join(directory, 'outside');
    git(directory, 'init', '--quiet', repository);
    git(repository, 'commit', '--quiet', '--allow-empty', '--message', 'Initial');
    git(repository, 'worktree', 'add', '--quiet', '--detach', linked);
    mkdirSync(outside);
    vi.stubEnv('GIT_DIR', git(linked, 'rev-parse', '--absolute-git-dir'));

    expect(getWorktreeNameForPath(outside)).toBeNull();
  });
});

describe('managedWorktreeForPath', () => {
  const roots = [
    { path: '/repo/.claude/worktrees', worktreeDepth: 1 },
    { path: '/codex/worktrees', worktreeDepth: 2 },
  ];

  it('finds Claude Code and Codex checkout roots from nested process paths', () => {
    expect(managedWorktreeForPath('/repo/.claude/worktrees/feature/apps/server', roots)).toBe(
      '/repo/.claude/worktrees/feature',
    );
    expect(managedWorktreeForPath('/codex/worktrees/d256/noemata/apps/server', roots)).toBe(
      '/codex/worktrees/d256/noemata',
    );
  });

  it('rejects paths outside managed roots and incomplete Codex paths', () => {
    expect(managedWorktreeForPath('/repo/manual/feature', roots)).toBeNull();
    expect(managedWorktreeForPath('/codex/worktrees/d256', roots)).toBeNull();
  });
});

describe('worktreePorts', () => {
  it('offsets every service base port by the same amount', () => {
    const ports = worktreePorts('foo');
    const offset = ports.server - SERVER_BASE_PORT;
    expect(offset).toBeGreaterThanOrEqual(1);
    expect(offset).toBeLessThanOrEqual(WORKTREE_PORT_RANGE);
    expect(ports.storybook).toBe(STORYBOOK_BASE_PORT + offset);
    expect(ports.website).toBe(WEBSITE_BASE_PORT + offset);
  });
});

describe('allWorktreePorts', () => {
  it('enumerates every service across the full offset band', () => {
    const ports = allWorktreePorts();
    // Three services (server, storybook, website) over every offset in the band.
    expect(ports).toHaveLength(WORKTREE_PORT_RANGE * 3);
    expect(ports).toContain(WEBSITE_BASE_PORT + 1);
    expect(ports).toContain(WEBSITE_BASE_PORT + WORKTREE_PORT_RANGE);
  });
});

describe('parseWorktreeList', () => {
  it('parses path, branch, locked and bare from porcelain blocks', () => {
    const output = [
      'worktree /repo',
      'HEAD ff4192a2',
      'branch refs/heads/main',
      '',
      'worktree /repo/.claude/worktrees/agent-1',
      'HEAD 3b448909',
      'branch refs/heads/worktree-agent-1',
      'locked claude agent agent-1 (pid 49451)',
      '',
      'worktree /repo/.claude/worktrees/detached',
      'HEAD 06c8fc0d',
      'detached',
      '',
    ].join('\n');
    expect(parseWorktreeList(output)).toEqual([
      { path: '/repo', branch: 'main', locked: false, bare: false },
      {
        path: '/repo/.claude/worktrees/agent-1',
        branch: 'worktree-agent-1',
        locked: true,
        bare: false,
      },
      { path: '/repo/.claude/worktrees/detached', branch: null, locked: false, bare: false },
    ]);
  });

  it('marks the bare main entry', () => {
    expect(parseWorktreeList('worktree /repo/.bare\nbare\n')).toEqual([
      { path: '/repo/.bare', branch: null, locked: false, bare: true },
    ]);
  });

  it('returns nothing for empty input', () => {
    expect(parseWorktreeList('')).toEqual([]);
  });
});
