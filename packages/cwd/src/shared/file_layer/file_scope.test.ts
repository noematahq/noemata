import { describe, expect, it } from 'vitest';
import {
  areaScope,
  DEFAULT_FILE_STORE_AREAS,
  DEPLOYMENT_HEAD_AREA,
  DEPLOYMENT_REVISIONS_AREA,
  WORKFLOW_SCHEDULE_STATE_AREA,
  WORKFLOW_STATE_AREA,
} from '../file_store/file_store_areas.ts';
import {
  ALL_FILES,
  DRAFT_FILES,
  narrowScope,
  PUBLISHED_FILES,
  type FileScope,
} from './file_layer.ts';

const area = (pattern: string) => ({ patterns: [pattern], exclude: [] });
const mayIntersect = (a: FileScope, b: FileScope) => narrowScope(a, b) !== null;

describe('narrowScope', () => {
  it('keeps the narrower pattern of each intersecting pair and the negations of both scopes', () => {
    const state = areaScope(DEFAULT_FILE_STORE_AREAS, WORKFLOW_STATE_AREA);
    const cases: Record<string, FileScope | null> = {
      'everything vs state': narrowScope(ALL_FILES, state),
      'no patterns vs head': narrowScope(
        { patterns: [], exclude: [] },
        area(DEPLOYMENT_HEAD_AREA.pattern),
      ),
      'one state file vs state': narrowScope(
        { patterns: ['.shared/workflows/a/b/state-1.txt'], exclude: [] },
        state,
      ),
      'one workflow vs state': narrowScope(
        { patterns: ['!**/*.tmp', '.shared/workflows/a/**'], exclude: [] },
        state,
      ),
      'frames and head vs head': narrowScope(
        { patterns: ['@frames/**', '.shared/deployment/**'], exclude: [] },
        area(DEPLOYMENT_HEAD_AREA.pattern),
      ),
      'frames vs state': narrowScope(
        { patterns: ['@frames/**'], exclude: ['**/.shared/**'] },
        state,
      ),
      'draft vs revisions': narrowScope(DRAFT_FILES, area(DEPLOYMENT_REVISIONS_AREA.pattern)),
    };
    expect(cases).toEqual({
      'everything vs state': { patterns: [WORKFLOW_STATE_AREA.pattern], exclude: state.exclude },
      'no patterns vs head': { patterns: [DEPLOYMENT_HEAD_AREA.pattern], exclude: [] },
      'one state file vs state': {
        patterns: ['.shared/workflows/a/b/state-1.txt'],
        exclude: state.exclude,
      },
      'one workflow vs state': {
        patterns: ['.shared/workflows/a/**'],
        exclude: ['**/*.tmp', ...state.exclude],
      },
      'frames and head vs head': { patterns: [DEPLOYMENT_HEAD_AREA.pattern], exclude: [] },
      'frames vs state': null,
      'draft vs revisions': null,
    });
  });
});

describe('scope intersection excludes unrelated file layers', () => {
  it('keeps a draft out of an area directory and an area out of a frame directory', () => {
    const frames = { patterns: ['@frames/**'], exclude: ['**/.shared/**'] };
    const cases: [string, boolean][] = [
      ['draft vs head', mayIntersect(DRAFT_FILES, area(DEPLOYMENT_HEAD_AREA.pattern))],
      ['draft vs revisions', mayIntersect(DRAFT_FILES, area(DEPLOYMENT_REVISIONS_AREA.pattern))],
      ['draft vs schedule', mayIntersect(DRAFT_FILES, area(WORKFLOW_SCHEDULE_STATE_AREA.pattern))],
      ['published vs draft', mayIntersect(PUBLISHED_FILES, DRAFT_FILES)],
      ['draft vs frames', mayIntersect(DRAFT_FILES, frames)],
      ['state vs frames', mayIntersect(area(WORKFLOW_STATE_AREA.pattern), frames)],
      [
        'state vs schedule',
        mayIntersect(area(WORKFLOW_STATE_AREA.pattern), area(WORKFLOW_SCHEDULE_STATE_AREA.pattern)),
      ],
      ['everything vs head', mayIntersect(ALL_FILES, area(DEPLOYMENT_HEAD_AREA.pattern))],
      [
        'no patterns vs head',
        mayIntersect({ patterns: [], exclude: [] }, area(DEPLOYMENT_HEAD_AREA.pattern)),
      ],
    ];
    expect(Object.fromEntries(cases)).toEqual({
      'draft vs head': false,
      'draft vs revisions': false,
      'draft vs schedule': false,
      'published vs draft': true,
      'draft vs frames': true,
      'state vs frames': false,
      'state vs schedule': false,
      'everything vs head': true,
      'no patterns vs head': true,
    });
  });

  it('separates the areas by first-match ownership, so a schedule directory lists only its own area', () => {
    const schedule = areaScope(DEFAULT_FILE_STORE_AREAS, WORKFLOW_SCHEDULE_STATE_AREA);
    const listed = DEFAULT_FILE_STORE_AREAS.filter((candidate) =>
      mayIntersect(areaScope(DEFAULT_FILE_STORE_AREAS, candidate), schedule),
    ).map((candidate) => candidate.id);
    expect(listed).toEqual(['workflow_schedule_state']);
  });
});
