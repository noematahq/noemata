import { describe, expect, it } from 'vitest';
import type { FileStoreNamespaceFilter } from '@noemata/cwd/file_store';
import { DEFAULT_FILE_STORE_AREAS, WORKFLOW_RUNS_AREA } from '@noemata/cwd/file_store/areas';
import {
  fileStoreExcludedAreas,
  fileStoreNamespaceAreas,
  fileStorePathAreas,
} from './file_store_area_filter.ts';

describe('file-store area hints', () => {
  it('classifies exact paths with first-match precedence and an explicit unclassified value', () => {
    expect(
      fileStorePathAreas(DEFAULT_FILE_STORE_AREAS, [
        'pack/.shared/workflows/f/w/schedule.json',
        'pack/.shared/workflows/f/w/runs/r/meta.json',
        'frame.json',
        'frame.json',
      ]).parameters,
    ).toEqual({ path_areas: ['workflow_schedule_state', 'workflow_runs', ''] });
    expect(
      fileStorePathAreas(
        [{ ...WORKFLOW_RUNS_AREA, id: 'all', pattern: '**' }, ...DEFAULT_FILE_STORE_AREAS],
        ['frame.json'],
      ).parameters,
    ).toEqual({ path_areas: ['all'] });
  });

  it('excludes declared areas covered by a literal subtree without excluding unclassified paths', () => {
    expect(
      fileStoreExcludedAreas(DEFAULT_FILE_STORE_AREAS, { exclude: ['**/.shared/**'] })?.parameters,
    ).toEqual({ excluded_areas: DEFAULT_FILE_STORE_AREAS.map((area) => area.id) });
    expect(
      fileStoreExcludedAreas(DEFAULT_FILE_STORE_AREAS, { patterns: ['**', '!**/.shared/**'] })
        ?.parameters,
    ).toEqual({ excluded_areas: DEFAULT_FILE_STORE_AREAS.map((area) => area.id) });
  });

  it('does not infer containment from suffixes, partial segments, or wildcard subtrees', () => {
    expect(
      ['.shared/**', '**/shared/**', '**/*/runs/**', '**/schedule.json'].map((pattern) =>
        fileStoreExcludedAreas([WORKFLOW_RUNS_AREA], { exclude: [pattern] }),
      ),
    ).toEqual([null, null, null, null]);
    expect(
      fileStoreExcludedAreas([WORKFLOW_RUNS_AREA], { exclude: [WORKFLOW_RUNS_AREA.pattern] })
        ?.parameters,
    ).toEqual({ excluded_areas: ['workflow_runs'] });
  });

  it('limits namespaces without shared to unclassified rows', () => {
    const namespaces: FileStoreNamespaceFilter[] = [
      'repository',
      ['~user', 'repository'],
      'shared',
      ['shared', 'repository'],
      null,
    ];
    expect(namespaces.map(fileStoreNamespaceAreas)).toEqual([
      { sql: 'area = {unclassified_area:String}', parameters: { unclassified_area: '' } },
      { sql: 'area = {unclassified_area:String}', parameters: { unclassified_area: '' } },
      null,
      null,
      null,
    ]);
  });
});
