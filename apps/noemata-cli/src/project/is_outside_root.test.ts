import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isOutsideRoot } from './is_outside_root.ts';

describe('isOutsideRoot', () => {
  const root = '/home/alice/repo';

  it('treats an absolute path under the root as inside', () => {
    expect(isOutsideRoot(root, path.join(root, '.claude/settings.json'))).toBe(false);
  });

  it('treats the root itself as inside', () => {
    expect(isOutsideRoot(root, root)).toBe(false);
  });

  it('treats a sibling/ancestor path as outside', () => {
    expect(isOutsideRoot(root, '/home/alice/.claude/settings.json')).toBe(true);
    expect(isOutsideRoot(root, '/home/alice')).toBe(true);
  });

  /**
   * The boundary is the repository, not the project: a project nested in it
   * shares the root, so a write landing beside it never counts as external.
   */
  it('treats a nested project’s sibling as inside the repository root', () => {
    expect(isOutsideRoot(root, path.join(root, 'apps/obs/.claude/settings.json'))).toBe(false);
  });

  it('does not treat a path with a shared prefix as inside (no string-prefix bug)', () => {
    // `/home/alice/repo-2` shares the `/home/alice/repo` prefix but is a
    // different directory — `path.relative` yields `../repo-2`, so it's outside.
    expect(isOutsideRoot(root, '/home/alice/repo-2/file.json')).toBe(true);
  });

  it('resolves `..` segments before comparing', () => {
    expect(isOutsideRoot(root, path.join(root, '..', 'escape.json'))).toBe(true);
    expect(isOutsideRoot(root, path.join(root, 'sub', '..', 'in.json'))).toBe(false);
  });

  /**
   * A project created in `$HOME` (outside any git tree) contains the very files
   * other projects reach out to. Classification decides both halves of the
   * feature, so the wizard doesn't raise a question about a file the install
   * would never drop.
   */
  it('treats a home-directory config as inside a root at home', () => {
    expect(isOutsideRoot('/home/alice', '/home/alice/.claude/settings.json')).toBe(false);
  });
});
