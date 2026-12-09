import { describe, expect, it } from 'vitest';
import { formatStackSummary, parsePushStackArgs, pushChangesRefs } from './push_stack_plan.mts';

describe('parsePushStackArgs', () => {
  it('reads branches bottom-up with the remote and push options', () => {
    expect({
      plain: parsePushStackArgs(['bottom', 'top']),
      options: parsePushStackArgs(['--remote', 'fork', '--no-push', 'bottom', 'top']),
    }).toEqual({
      plain: { branches: ['bottom', 'top'], remote: 'origin', push: true },
      options: { branches: ['bottom', 'top'], remote: 'fork', push: false },
    });
  });

  it('rejects no branches, a repeated branch, an unknown flag, and a missing remote', () => {
    expect([
      parsePushStackArgs([]),
      parsePushStackArgs(['a', 'a']),
      parsePushStackArgs(['--force', 'a']),
      parsePushStackArgs(['a', '--remote']),
    ]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe('formatStackSummary', () => {
  it('prints one line per branch with its outcome, time, tips, and push', () => {
    const tip = (letter: string) => letter.repeat(40);
    const short = (letter: string) => letter.repeat(12);
    expect(
      formatStackSummary(
        [
          { branch: 'bottom', outcome: 'gated', seconds: 31.24, before: tip('a'), after: tip('b') },
          {
            branch: 'middle',
            outcome: 'passed_before',
            seconds: null,
            before: tip('c'),
            after: tip('c'),
          },
          { branch: 'top', outcome: 'failed', seconds: 12, before: tip('d'), after: tip('d') },
        ],
        true,
      ).split('\n'),
    ).toEqual([
      `bottom  gated in 31.2s         ${short('a')} → ${short('b')}  pushed`,
      `middle  passed before          ${short('c')}  pushed`,
      `top     FAILED in 12.0s        ${short('d')}`,
    ]);
  });
});

describe('pushChangesRefs', () => {
  it('reports whether a dry-run push would change a remote ref', () => {
    const lines = (...refs: string[]) => ['To /tmp/remote.git', ...refs, 'Done'].join('\n');
    expect({
      upToDate: pushChangesRefs(lines('=\trefs/heads/a:refs/heads/a\t[up to date]')),
      newBranch: pushChangesRefs(
        lines(
          '=\trefs/heads/a:refs/heads/a\t[up to date]',
          '*\trefs/heads/b:refs/heads/b\t[new branch]',
        ),
      ),
    }).toEqual({ upToDate: false, newBranch: true });
  });
});
