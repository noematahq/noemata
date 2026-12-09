import { describe, expect, it } from 'vitest';
import { formatConflicts } from './format_conflicts.ts';

describe('formatConflicts', () => {
  it('counts the conflicts and lists their paths by kind', () => {
    expect(
      formatConflicts([
        { kind: 'first-run-divergent', path: '@frames/b.md' },
        { kind: 'both-edited', path: '@frames/c.md' },
        { kind: 'first-run-divergent', path: '@frames/a.md' },
      ]).split('\n'),
    ).toEqual([
      '3 path(s) conflict with the deployment:',
      '  Differ on first run:',
      '    @frames/a.md',
      '    @frames/b.md',
      '  Both edited:',
      '    @frames/c.md',
    ]);
  });
});
