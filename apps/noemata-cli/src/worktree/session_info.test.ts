import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseDesktopSession,
  parseSessionTitle,
  readSessionInfo,
  resolveSessionInfo,
  sessionDirFor,
} from './session_info.ts';

describe('sessionDirFor', () => {
  it('dashifies the absolute worktree path the way Claude Code does', () => {
    expect(sessionDirFor('/Users/x/dev/repo/.claude/worktrees/foo')).toBe(
      join(homedir(), '.claude', 'projects', '-Users-x-dev-repo--claude-worktrees-foo'),
    );
  });
});

describe('parseSessionTitle', () => {
  it('returns the last ai-title entry', () => {
    const content = [
      '{"type":"ai-title","aiTitle":"First guess"}',
      '{"type":"user","content":"hi"}',
      '{"type":"ai-title","aiTitle":"Refined title"}',
    ].join('\n');
    expect(parseSessionTitle(content)).toBe('Refined title');
  });

  it('falls back to the collapsed, truncated last prompt', () => {
    const content = [
      `{"type":"last-prompt","lastPrompt":"early"}`,
      `{"type":"last-prompt","lastPrompt":"do   the\\nthing"}`,
    ].join('\n');
    expect(parseSessionTitle(content)).toBe('do the thing');

    const long = `{"type":"last-prompt","lastPrompt":"${'x'.repeat(200)}"}`;
    const title = parseSessionTitle(long);
    expect(title).toHaveLength(80);
    expect(title?.endsWith('…')).toBe(true);
  });

  it('prefers an ai-title over a last-prompt fallback', () => {
    const content = [
      '{"type":"last-prompt","lastPrompt":"the prompt"}',
      '{"type":"ai-title","aiTitle":"The Title"}',
    ].join('\n');
    expect(parseSessionTitle(content)).toBe('The Title');
  });

  it('returns null when neither is present and ignores malformed lines', () => {
    expect(parseSessionTitle('')).toBeNull();
    expect(parseSessionTitle('{"type":"user"}\nnot json\n')).toBeNull();
  });
});

describe('parseDesktopSession', () => {
  it('extracts cwd, title, activity time, and archived flag', () => {
    const raw = JSON.stringify({
      cwd: '/wt/foo',
      title: 'Some session',
      lastActivityAt: 1_780_000_000_000,
      isArchived: true,
    });
    expect(parseDesktopSession(raw)).toEqual({
      cwd: '/wt/foo',
      session: {
        title: 'Some session',
        lastActivityAt: new Date(1_780_000_000_000),
        archived: true,
      },
    });
  });

  it('returns null without a string cwd or numeric timestamp', () => {
    expect(parseDesktopSession('not json')).toBeNull();
    expect(parseDesktopSession(JSON.stringify({ title: 'x' }))).toBeNull();
    expect(parseDesktopSession(JSON.stringify({ cwd: '/wt', lastActivityAt: 'soon' }))).toBeNull();
  });

  it('defaults a missing title to null and archived to false', () => {
    const parsed = parseDesktopSession(JSON.stringify({ cwd: '/wt', lastActivityAt: 1 }));
    expect(parsed?.session).toEqual({ title: null, lastActivityAt: new Date(1), archived: false });
  });
});

describe('resolveSessionInfo', () => {
  const cli = { title: 'cli title', lastUpdated: new Date(2_000) };
  const desktop = { title: 'desktop title', lastActivityAt: new Date(1_000), archived: true };

  it('is untracked when neither store has a session', () => {
    expect(resolveSessionInfo(null, null)).toEqual({
      title: null,
      lastUpdated: null,
      archived: false,
    });
  });

  it('takes time and title from the most recent store', () => {
    // CLI newer → CLI time + title.
    expect(resolveSessionInfo(cli, desktop)).toMatchObject({
      title: 'cli title',
      lastUpdated: new Date(2_000),
    });
    // Desktop newer → desktop time + title.
    expect(resolveSessionInfo({ ...cli, lastUpdated: new Date(500) }, desktop)).toMatchObject({
      title: 'desktop title',
      lastUpdated: new Date(1_000),
    });
  });

  it('takes archived state from Claude Desktop even when the CLI write is newer', () => {
    expect(resolveSessionInfo(cli, desktop).archived).toBe(true);
    expect(resolveSessionInfo(cli, { ...desktop, archived: false }).archived).toBe(false);
    // No desktop session at all → never archived.
    expect(resolveSessionInfo(cli, null).archived).toBe(false);
  });

  it('borrows a title from the other store when the most recent lacks one', () => {
    expect(
      resolveSessionInfo({ title: null, lastUpdated: new Date(2_000) }, desktop),
    ).toMatchObject({
      title: 'desktop title',
      lastUpdated: new Date(2_000),
    });
  });
});

describe('readSessionInfo', () => {
  it('is untracked when the worktree has no transcript and no desktop session', async () => {
    expect(await readSessionInfo('/nonexistent/worktree/path/zzz', new Map())).toEqual({
      title: null,
      lastUpdated: null,
      archived: false,
    });
  });
});
