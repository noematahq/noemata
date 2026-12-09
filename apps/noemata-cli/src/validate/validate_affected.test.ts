import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { toWorkspacePaths } from '../checks/selection.ts';

const PROJECT_DIR = '/repo/projects/app';
const TREE = new Map<string, unknown>([
  ['@frames/services/index.frame.json', null],
  ['@frames/services/{ServiceName}/index.frame.json', null],
  ['@frames/shared/base.frame.json', null],
  ['@frames/shared/buttons.templates.json', null],
]);

describe('toWorkspacePaths', () => {
  it('maps an absolute path inside the project to its workspace path', () => {
    expect(
      toWorkspacePaths(
        [path.join(PROJECT_DIR, '@frames/shared/base.frame.json')],
        PROJECT_DIR,
        '/anywhere',
        TREE,
      ),
    ).toEqual(['@frames/shared/base.frame.json']);
  });

  it('resolves a cwd-relative path against the given cwd', () => {
    expect(
      toWorkspacePaths(['@frames/services/index.frame.json'], PROJECT_DIR, PROJECT_DIR, TREE),
    ).toEqual(['@frames/services/index.frame.json']);
  });

  it('resolves a project-relative path even when cwd is elsewhere (e.g. --project)', () => {
    expect(
      toWorkspacePaths(['@frames/shared/base.frame.json'], PROJECT_DIR, '/some/other/cwd', TREE),
    ).toEqual(['@frames/shared/base.frame.json']);
  });

  it('keeps a concrete parameterized path verbatim (never routed through globbing)', () => {
    expect(
      toWorkspacePaths(
        [path.join(PROJECT_DIR, '@frames/services/{ServiceName}/index.frame.json')],
        PROJECT_DIR,
        '/anywhere',
        TREE,
      ),
    ).toEqual(['@frames/services/{ServiceName}/index.frame.json']);
  });

  it('expands a glob against the tree paths', () => {
    expect(
      toWorkspacePaths(['@frames/shared/*.frame.json'], PROJECT_DIR, PROJECT_DIR, TREE).sort(),
    ).toEqual(['@frames/shared/base.frame.json']);
  });

  it('drops paths outside the project', () => {
    expect(
      toWorkspacePaths(['/repo/projects/other/@frames/x.frame.json'], PROJECT_DIR, '/x', TREE),
    ).toEqual([]);
  });

  it('matches a glob that spans a parameterized frame path', () => {
    // `{` / `}` match literally, so a glob can cross a `{ServiceName}` segment.
    expect(
      toWorkspacePaths(
        ['@frames/services/{ServiceName}/*.frame.json'],
        PROJECT_DIR,
        PROJECT_DIR,
        TREE,
      ),
    ).toEqual(['@frames/services/{ServiceName}/index.frame.json']);
  });

  it('skips a glob that uses unsupported pattern syntax', () => {
    // Character classes are still outside the subset; the glob is skipped rather
    // than throwing.
    expect(toWorkspacePaths(['@frames/[ab]/*.frame.json'], PROJECT_DIR, PROJECT_DIR, TREE)).toEqual(
      [],
    );
  });
});
