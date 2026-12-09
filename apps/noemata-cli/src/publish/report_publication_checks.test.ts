import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ClackPrompts from '@clack/prompts';
import { log } from '@clack/prompts';
import type { PublicationIssue } from '@noemata/deployment/publication/validate_publication.ts';
import { reportPublicationChecks } from './report_publication_checks.ts';

vi.mock('@clack/prompts', async (importOriginal) => ({
  ...(await importOriginal<typeof ClackPrompts>()),
  log: { info: vi.fn(), warn: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

function issue(
  fields: Partial<PublicationIssue> & Pick<PublicationIssue, 'path'>,
): PublicationIssue {
  return {
    target: fields.path,
    line: 1,
    column: 1,
    severity: 'error',
    message: 'invalid value',
    pointer: null,
    snippet: null,
    state: null,
    ...fields,
  };
}

describe('reportPublicationChecks', () => {
  let workspace: string;

  beforeEach(async () => {
    workspace = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-report-checks-'));
    await fsp.mkdir(path.join(workspace, '@frames'));
    await Promise.all(
      ['home', 'migrated'].map((name) =>
        fsp.writeFile(path.join(workspace, `@frames/${name}.frame.json`), '{}'),
      ),
    );
    vi.mocked(log.error).mockClear();
    vi.mocked(log.warn).mockClear();
  });

  afterEach(async () => {
    await fsp.rm(workspace, { recursive: true, force: true });
  });

  it('locates findings in files on disk, staged files, and files only in the revision', async () => {
    await reportPublicationChecks(
      {
        ok: false,
        issues: [
          issue({
            path: '@frames/home.frame.json',
            target: 'home',
            line: 4,
            column: 54,
            pointer: '/page/title',
            snippet: '> 4 | "title": 1',
          }),
          issue({ path: '@frames/home.frame.json', severity: 'warning', line: 2, column: 3 }),
          issue({ path: '@frames/migrated.frame.json', line: 7, column: 9, pointer: '/page' }),
          issue({ path: '@frames/remote.frame.json', line: 3, column: 5 }),
        ],
      },
      { workspace, remedy: 'Fix them.', staged: new Set(['@frames/migrated.frame.json']) },
    );

    expect({
      error: vi.mocked(log.error).mock.calls.map(([message]) => message),
      warn: vi.mocked(log.warn).mock.calls.map(([message]) => message),
    }).toEqual({
      error: [
        `${workspace}/@frames/home.frame.json:4:54 invalid value\n  > 4 | "title": 1`,
        `${workspace}/@frames/migrated.frame.json (upgraded) /page invalid value`,
        '@frames/remote.frame.json:3:5 invalid value',
        '3 validation issues — nothing was published. Fix them.',
      ],
      warn: [`${workspace}/@frames/home.frame.json:2:3 invalid value`],
    });
  });
});
