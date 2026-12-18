import { describe, expect, it } from 'vitest';
import { coverListedFiles } from './prettier_targets.mts';

function cover(ignoredDirectories: string[], skipped: string[] = []) {
  return coverListedFiles({
    files: [
      '.claude/settings.json',
      '.claude/skills/run-checks',
      '.claude/skills/x/SKILL.md',
      '.gitignore',
      'docs/a.md',
      'docs/b/c.md',
      'packages/a/package.json',
      'packages/a/src/a.ts',
      'packages/b/src/b.ts',
    ],
    ignoredDirectories,
    isWalked: (entry) => !skipped.includes(entry),
  });
}

describe('coverListedFiles', () => {
  it('lists the top-level entries when nothing below them is ignored', () => {
    expect(cover([])).toEqual(['.claude', '.gitignore', 'docs', 'packages']);
  });

  it('splits the directories that hold an ignored directory', () => {
    expect(
      cover([
        '.claude/worktrees/',
        'node_modules/',
        'packages/a/node_modules/',
        'packages/b/dist/',
      ]),
    ).toEqual([
      '.claude/settings.json',
      '.claude/skills',
      '.gitignore',
      'docs',
      'packages/a/package.json',
      'packages/a/src',
      'packages/b/src',
    ]);
  });

  it('leaves out symbolic links and deleted files', () => {
    expect(
      cover(['.claude/skills/noemata-overview/'], ['.claude/skills/run-checks', '.gitignore']),
    ).toEqual(['.claude/settings.json', '.claude/skills/x', 'docs', 'packages']);
  });
});
