import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git } from '@noemata/dev-config/testing/git.ts';
import { DISTRIBUTION_SNAPSHOT } from './distribution_snapshot.mts';
import {
  fixupsNeedRerun,
  formatStatusEntries,
  isHookInvocation,
  parseStatusEntries,
  prePushBase,
  resolvePrePushBase,
} from './pre_push_tree.mts';

describe('parseStatusEntries', () => {
  it('reads modified, added and untracked entries', () => {
    const stdout = ' M packages/frames/src/a.ts\0A  packages/frames/src/b.ts\0?? scratch.txt\0';
    expect(parseStatusEntries(stdout)).toEqual([
      { code: ' M', paths: ['packages/frames/src/a.ts'] },
      { code: 'A ', paths: ['packages/frames/src/b.ts'] },
      { code: '??', paths: ['scratch.txt'] },
    ]);
  });

  it('pairs a rename with the source path in the next field', () => {
    const stdout = 'R  new.ts\0old.ts\0 M other.ts\0';
    expect(parseStatusEntries(stdout)).toEqual([
      { code: 'R ', paths: ['new.ts', 'old.ts'] },
      { code: ' M', paths: ['other.ts'] },
    ]);
  });

  it('keeps paths containing spaces intact', () => {
    expect(parseStatusEntries('?? some dir/a file.md\0')).toEqual([
      { code: '??', paths: ['some dir/a file.md'] },
    ]);
  });

  it('returns nothing for a clean tree', () => {
    expect(parseStatusEntries('')).toEqual([]);
  });
});

describe('formatStatusEntries', () => {
  it('indents each entry and renders a rename as source -> destination', () => {
    expect(
      formatStatusEntries([
        { code: ' M', paths: ['a.ts'] },
        { code: 'R ', paths: ['new.ts', 'old.ts'] },
      ]),
    ).toBe('   M a.ts\n  R  old.ts -> new.ts');
  });
});

describe('isHookInvocation', () => {
  it('recognises GIT_PREFIX at the work tree root and in a subdirectory', () => {
    expect({
      root: isHookInvocation({ GIT_PREFIX: '' }),
      subdirectory: isHookInvocation({ GIT_PREFIX: 'apps/dev-cli/' }),
    }).toEqual({ root: true, subdirectory: true });
  });

  it('treats a plain shell as a hand run', () => {
    expect(isHookInvocation({ PATH: '/usr/bin' })).toBe(false);
  });

  it('recognises pre-push hooks in the main checkout and a linked worktree', (t) => {
    const directory = mkdtempSync(join(tmpdir(), 'pre-push-hook-'));
    t.onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const main = join(directory, 'main');
    const linked = join(directory, 'linked');
    const remote = join(directory, 'remote.git');
    const hooks = join(directory, 'hooks');
    const hookEnvironment = join(directory, 'hook-environment');
    git(directory, 'init', '--quiet', main);
    git(main, 'commit', '--quiet', '--allow-empty', '--message', 'Base');
    git(main, 'worktree', 'add', '--quiet', '-b', 'linked', linked);
    git(directory, 'init', '--quiet', '--bare', remote);
    mkdirSync(hooks);
    writeFileSync(join(hooks, 'pre-push'), `#!/bin/sh\nenv > '${hookEnvironment}'\n`, {
      mode: 0o755,
    });
    git(main, 'config', 'core.hooksPath', hooks);

    /** Pushes from `checkout` and returns the environment Git gave the hook. */
    const hookEnvironmentFor = (checkout: string, branch: string): NodeJS.ProcessEnv => {
      rmSync(hookEnvironment, { force: true });
      git(checkout, 'push', '--quiet', remote, `HEAD:refs/heads/${branch}`);
      return Object.fromEntries(
        readFileSync(hookEnvironment, 'utf8')
          .split('\n')
          .filter((line) => line.includes('='))
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      );
    };

    expect({
      mainCheckout: isHookInvocation(hookEnvironmentFor(main, 'from-main')),
      linkedWorktree: isHookInvocation(hookEnvironmentFor(linked, 'from-linked')),
    }).toEqual({ mainCheckout: true, linkedWorktree: true });
  });
});

describe('fixupsNeedRerun', () => {
  it('reruns for any fixup path other than the distribution snapshot', () => {
    expect({
      none: fixupsNeedRerun([]),
      snapshotOnly: fixupsNeedRerun([DISTRIBUTION_SNAPSHOT]),
      source: fixupsNeedRerun(['packages/frames/src/a.ts']),
      snapshotAndSource: fixupsNeedRerun([DISTRIBUTION_SNAPSHOT, 'packages/frames/src/a.ts']),
    }).toEqual({ none: false, snapshotOnly: false, source: true, snapshotAndSource: true });
  });
});

describe('prePushBase', () => {
  it('uses origin/main by default and accepts an environment override', () => {
    expect(prePushBase({})).toBe('origin/main');
    expect(prePushBase({ NOEMATA_PRE_PUSH_BASE: 'stack-base' })).toBe('stack-base');
  });
});

describe('resolvePrePushBase', () => {
  it('resolves a real ref to a commit and rejects one git cannot name', () => {
    expect(resolvePrePushBase('HEAD')).toMatch(/^[0-9a-f]{40}$/);
    expect(resolvePrePushBase('noemata-pre-push-base-that-does-not-exist')).toBeUndefined();
  });
});
