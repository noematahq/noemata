import { describe, expect, it } from 'vitest';
import type { SessionInfo } from './session_info.ts';
import {
  identity,
  isSafe,
  killOptionLabel,
  mergeLabel,
  relativeTime,
  removeOptionLabel,
  sessionStatus,
  worktreeOptionLabel,
  type WorktreeView,
} from './worktree_clean_view.ts';

const NOW = 1_000_000_000_000;

/** Strip ANSI so assertions hold regardless of color support in the test env. */
// eslint-disable-next-line no-control-regex
const plain = (s: string): string => s.replace(/\[[0-9;]*m/g, '');

function session(overrides: Partial<SessionInfo> = {}): SessionInfo {
  return { title: null, lastUpdated: null, archived: false, ...overrides };
}

function view(overrides: Partial<WorktreeView> = {}): WorktreeView {
  return {
    name: 'foo',
    branch: 'claude/foo',
    merge: { state: 'merged', ahead: 0 },
    dirty: false,
    live: false,
    session: session(),
    ...overrides,
  };
}

describe('sessionStatus', () => {
  it('reflects session metadata only, ignoring running processes', () => {
    expect(sessionStatus(view({ live: true, session: session() }))).toBe('untracked');
    expect(sessionStatus(view({ session: session() }))).toBe('untracked');
  });

  it('is archived or active per the Desktop flag for a tracked session', () => {
    expect(
      sessionStatus(view({ session: session({ lastUpdated: new Date(NOW), archived: true }) })),
    ).toBe('archived');
    expect(
      sessionStatus(view({ session: session({ lastUpdated: new Date(NOW), archived: false }) })),
    ).toBe('active');
  });
});

describe('isSafe', () => {
  it('is safe only when merged, clean, and not live', () => {
    expect(isSafe(view())).toBe(true);
    expect(isSafe(view({ dirty: true }))).toBe(false);
    expect(isSafe(view({ live: true }))).toBe(false);
    expect(isSafe(view({ merge: { state: 'unmerged', ahead: 2 } }))).toBe(false);
    expect(isSafe(view({ merge: { state: 'unknown', ahead: 0 } }))).toBe(false);
  });
});

describe('identity', () => {
  it('omits a worktree name the branch already encodes', () => {
    expect(identity('foo', null)).toBe('foo');
    expect(identity('foo', 'foo')).toBe('foo');
    expect(identity('foo', 'claude/foo')).toBe('claude/foo');
    expect(identity('amazing-kilby', 'claude/cel-lead-lag')).toBe(
      'claude/cel-lead-lag (amazing-kilby)',
    );
  });
});

describe('mergeLabel', () => {
  it('renders each merge state', () => {
    expect(mergeLabel({ state: 'merged', ahead: 0 })).toBe('merged');
    expect(mergeLabel({ state: 'unmerged', ahead: 3 })).toBe('3 unmerged');
    expect(mergeLabel({ state: 'unknown', ahead: 0 })).toBe('merge ?');
  });
});

describe('relativeTime', () => {
  it('renders the distance from now with a suffix', () => {
    expect(relativeTime(new Date(NOW), NOW)).toBe('less than a minute ago');
    expect(relativeTime(new Date(NOW - 5 * 60_000), NOW)).toBe('5 minutes ago');
    expect(relativeTime(new Date(NOW - 3 * 3_600_000), NOW)).toBe('about 3 hours ago');
  });
});

describe('worktreeOptionLabel', () => {
  it('puts status + identity on line one and metadata on line two', () => {
    const label = worktreeOptionLabel(
      view({
        merge: { state: 'unmerged', ahead: 2 },
        dirty: true,
        session: session({ title: 'Fix the thing', lastUpdated: new Date(NOW - 60_000) }),
      }),
      NOW,
    );
    const [head, meta] = plain(label).split('\n');
    expect(head).toBe('active     foo [claude/foo]');
    expect(meta).toBe('   2 unmerged  dirty  1 minute ago  · Fix the thing');
  });
});

describe('killOptionLabel', () => {
  it('leads with the title and lists running processes', () => {
    const label = killOptionLabel({
      name: 'foo',
      branch: 'claude/foo',
      title: 'My session',
      processes: ['server', 'storybook'],
    });
    expect(plain(label)).toBe('My session\n   claude/foo   running: server, storybook');
  });

  it('falls back to the identity when there is no title', () => {
    const label = killOptionLabel({
      name: 'amazing-kilby',
      branch: 'claude/cel-lead-lag',
      title: null,
      processes: ['playwright'],
    });
    expect(plain(label)).toBe('claude/cel-lead-lag (amazing-kilby)\n   running: playwright');
  });
});

describe('removeOptionLabel', () => {
  it('leads with the title; line two carries identity, status, time, and risk', () => {
    const label = removeOptionLabel(
      view({
        merge: { state: 'unmerged', ahead: 2 },
        dirty: true,
        live: true,
        session: session({ title: 'T', lastUpdated: new Date(NOW - 60_000), archived: false }),
      }),
      NOW,
    );
    expect(plain(label)).toBe(
      'T\n   claude/foo  ·  active  ·  1 minute ago  ·  2 unmerged, dirty, running',
    );
  });

  it('shows just identity + status for an untracked, clean worktree', () => {
    const label = removeOptionLabel(view({ session: session() }), NOW);
    expect(plain(label)).toBe('claude/foo\n   untracked');
  });
});
