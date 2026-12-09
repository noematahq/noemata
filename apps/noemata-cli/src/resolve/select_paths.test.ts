import { describe, expect, it } from 'vitest';
import type { DraftUpdatePlan } from '@noemata/cwd/deployment/draft_update';
import { PathPatternError } from '@noemata/cwd/file_system';
import { selectPaths } from './select_paths.ts';

const plan: DraftUpdatePlan = {
  revision: {
    id: 'r2',
    parent: 'r1',
    generation: 2,
    schema_version: 3,
    deployment_name: 'noemata',
    author: { name: 'jane', username: 'jane' },
    message: 'Publish',
    timestamp: '2026-09-24T00:00:00.000Z',
    noemata_version: null,
  },
  take: [],
  adopt: [],
  kept: [
    { path: '@frames/services/list.frame.json', draft: 'a', revision: 'b' },
    { path: 'notes/today.md', draft: 'c', revision: null },
  ],
  keptOlderBases: false,
  conflicts: [
    { path: '@frames/services/detail.frame.json', draft: 'x', revision: 'y', kind: 'both-edited' },
    {
      path: '@frames/hosts/index.frame.json',
      draft: null,
      revision: 'z',
      kind: 'deleted-locally-edited-remotely',
    },
  ],
  local: [],
};

const paths = (selected: ReturnType<typeof selectPaths>) => ({
  conflicts: selected.conflicts.map(({ path }) => path),
  changes: selected.changes.map(({ path }) => path),
  unmatched: selected.unmatched,
});

describe('selectPaths', () => {
  it('selects every conflict and no local change without arguments', () => {
    expect(paths(selectPaths(plan, []))).toEqual({
      conflicts: ['@frames/services/detail.frame.json', '@frames/hosts/index.frame.json'],
      changes: [],
      unmatched: [],
    });
  });

  it('selects conflicts and local changes by exact paths and glob patterns, and reports arguments that match nothing', () => {
    expect(
      paths(selectPaths(plan, ['@frames/services/**', 'notes/today.md', '@frames/missing.json'])),
    ).toEqual({
      conflicts: ['@frames/services/detail.frame.json'],
      changes: ['@frames/services/list.frame.json', 'notes/today.md'],
      unmatched: ['@frames/missing.json'],
    });
  });

  it('refuses a pattern the file store cannot match', () => {
    expect(() => selectPaths(plan, ['@frames/{a,b}.json'])).toThrow(PathPatternError);
  });
});
