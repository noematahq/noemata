import { describe, expect, it } from 'vitest';
import { InvalidFileStoreRetentionError } from './file_store_area_errors.ts';
import { InvalidFileStoreAreaIDError } from './invalid_file_store_area_id_error.ts';
import {
  assertFileStoreArea,
  assertFileStoreAreas,
  areaForPath,
  DEFAULT_FILE_STORE_AREAS,
  DEPLOYMENT_HEAD_AREA,
  DEPLOYMENT_REVISIONS_AREA,
  FILE_STORE_SCHEMA_AREA,
  RESOURCE_LEDGER_AREA,
  resolveFileStoreAreas,
  WORKFLOW_DATA_AREA,
  WORKFLOW_RUNS_AREA,
  WORKFLOW_SCHEDULE_STATE_AREA,
  WORKFLOW_STATE_AREA,
} from './file_store_areas.ts';

describe('resolveFileStoreAreas', () => {
  it('yields the defaults when nothing is configured', () => {
    expect(resolveFileStoreAreas()).toEqual([...DEFAULT_FILE_STORE_AREAS]);
    expect(resolveFileStoreAreas({})).toEqual([
      {
        id: 'file_store_schema',
        pattern: '.shared/schema/**',
        retention: { forever: {} },
        indexed: false,
        consistency: 'eventual',
      },
      {
        id: 'workflow_runs',
        pattern: '**/.shared/workflows/*/*/runs/**',
        retention: { expire_after: { days: 30 } },
        indexed: false,
        consistency: 'eventual',
      },
      {
        id: 'workflow_schedule_state',
        pattern: '**/.shared/workflows/*/*/schedule.json',
        retention: { expire_after: { days: 90 } },
        indexed: false,
        consistency: 'atomic',
      },
      {
        id: 'workflow_state',
        pattern: '**/.shared/workflows/*/*/state*',
        retention: { expire_after: { days: 90 } },
        indexed: false,
        consistency: 'eventual',
      },
      {
        id: 'workflow_data',
        pattern: '**/.shared/workflows/*/*/data/**',
        retention: { forever: {} },
        indexed: false,
        consistency: 'eventual',
      },
      {
        id: 'deployment_head',
        pattern: '.shared/deployment/head.json',
        retention: { forever: {} },
        indexed: false,
        consistency: 'atomic',
      },
      {
        id: 'deployment_revisions',
        pattern: '.shared/deployment/revisions/*.json',
        retention: { forever: {} },
        indexed: false,
        consistency: 'eventual',
      },
      {
        id: 'resource_ledger',
        pattern: '.shared/resources/*.json',
        retention: { forever: {} },
        indexed: false,
        consistency: 'eventual',
      },
    ]);
  });

  it('matches nested paths and gives the first matching pattern precedence', () => {
    const forever = {
      id: 'protected_state',
      pattern: '**/state.json',
      retention: { forever: {} },
      indexed: false,
      consistency: 'eventual',
    } as const;
    const nested = {
      id: 'nested',
      pattern: '**/.shared/workflows/*/*/**',
      retention: { expire_after: { days: 30 } },
      indexed: true,
      consistency: 'eventual',
    } as const;

    expect(
      areaForPath(
        [forever, nested],
        '@frames/team/service.frame.json/.shared/workflows/check/errors/state.json',
      ),
    ).toBe(forever);
    expect(
      areaForPath(
        [forever, nested],
        '@frames/team/service.frame.json/.shared/workflows/check/errors/runs/run-1/meta.json',
      ),
    ).toBe(nested);
    expect(areaForPath([forever, nested], '@frames/team/service.frame.json')).toBeNull();
  });

  it('applies configured retention days per area, keeping structure', () => {
    expect(
      resolveFileStoreAreas({ run_retention_days: 7, schedule_state_retention_days: 365 }),
    ).toEqual([
      FILE_STORE_SCHEMA_AREA,
      { ...WORKFLOW_RUNS_AREA, retention: { expire_after: { days: 7 } } },
      { ...WORKFLOW_SCHEDULE_STATE_AREA, retention: { expire_after: { days: 365 } } },
      { ...WORKFLOW_STATE_AREA, retention: { expire_after: { days: 365 } } },
      WORKFLOW_DATA_AREA,
      DEPLOYMENT_HEAD_AREA,
      DEPLOYMENT_REVISIONS_AREA,
      RESOURCE_LEDGER_AREA,
    ]);
  });

  it('overrides independently', () => {
    const areas = resolveFileStoreAreas({ schedule_state_retention_days: 180 });
    expect(areas.map((area) => area.retention)).toEqual([
      { forever: {} },
      { expire_after: { days: 30 } },
      { expire_after: { days: 180 } },
      { expire_after: { days: 180 } },
      { forever: {} },
      { forever: {} },
      { forever: {} },
      { forever: {} },
    ]);
  });

  it('rejects a retention that is not a positive whole number of days', () => {
    for (const days of [0, -1, 7.5, Number.NaN]) {
      expect(() => resolveFileStoreAreas({ run_retention_days: days })).toThrow(
        InvalidFileStoreRetentionError,
      );
    }
    expect(() =>
      assertFileStoreArea({ ...WORKFLOW_RUNS_AREA, retention: { expire_after: { days: 0 } } }),
    ).toThrow(InvalidFileStoreRetentionError);
    expect(() =>
      assertFileStoreArea({ ...WORKFLOW_RUNS_AREA, retention: { forever: {} } }),
    ).not.toThrow();
  });

  it('rejects unsupported path patterns', () => {
    expect(() =>
      assertFileStoreArea({
        id: 'invalid_pattern',
        pattern: '**/[state].json',
        retention: { forever: {} },
        indexed: false,
        consistency: 'eventual',
      }),
    ).toThrow('character classes');
    expect(() =>
      assertFileStoreArea({
        id: 'invalid_pattern',
        pattern: '!**/state.json',
        retention: { forever: {} },
        indexed: false,
        consistency: 'eventual',
      }),
    ).toThrow('unexpected leading "!"');
    expect(() =>
      areaForPath(
        [
          {
            id: 'invalid_pattern',
            pattern: '!**/state.json',
            retention: { forever: {} },
            indexed: false,
            consistency: 'eventual',
          },
        ],
        'run/state.json',
      ),
    ).toThrow('unexpected leading "!"');
  });

  it('keeps IDs stable across policy changes and validates their uniqueness', () => {
    const configured = resolveFileStoreAreas({ run_retention_days: 7 });
    expect(configured.map(({ id }) => id)).toEqual(DEFAULT_FILE_STORE_AREAS.map(({ id }) => id));
    expect(() => assertFileStoreAreas(configured)).not.toThrow();
    const moved = { ...WORKFLOW_RUNS_AREA, pattern: '**/relocated/runs/**' };
    expect(areaForPath([moved], 'team/relocated/runs/run1/meta.json')?.id).toBe('workflow_runs');
    expect(() => assertFileStoreAreas([WORKFLOW_RUNS_AREA, moved])).toThrow(
      InvalidFileStoreAreaIDError,
    );
    expect(() => assertFileStoreAreas([])).not.toThrow();
  });

  it.each(['', 'WorkflowRuns', 'workflow-runs', 'workflow__runs', '_runs'])(
    'rejects invalid ID %j',
    (id) => {
      expect(() => assertFileStoreArea({ ...WORKFLOW_RUNS_AREA, id })).toThrow(
        InvalidFileStoreAreaIDError,
      );
    },
  );
});
