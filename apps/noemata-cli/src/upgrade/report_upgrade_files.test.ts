import * as clack from '@clack/prompts';
import { beforeEach, expect, it, vi } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import { reportUpgradeFiles } from './report_upgrade_files.ts';
import { upgradeDiff, upgradeSummary } from './upgrade_review.ts';

vi.mock('@clack/prompts', () => ({ log: { message: vi.fn(), step: vi.fn() } }));
beforeEach(() => vi.clearAllMocks());

it.each([false, true])(
  'keeps additions distinct from edits to empty files with verbose=%s',
  (verbose) => {
    const empty = [withHash({ path: 'README.md', contents: { string: '' } })];
    const filled = [withHash({ path: 'README.md', contents: { string: 'Contents\n' } })];
    const review = {
      publicationDiff: upgradeDiff([], filled),
      workspaceDiff: upgradeDiff(empty, filled),
      publicationSummary: upgradeSummary([], filled),
      workspaceSummary: upgradeSummary(empty, filled),
    };
    expect(review.publicationDiff).toBe(review.workspaceDiff);
    reportUpgradeFiles(review, { verbose });
    expect({
      messages: vi.mocked(clack.log.message).mock.calls,
      statuses: vi.mocked(clack.log.step).mock.calls,
    }).toEqual(
      verbose
        ? {
            messages: [
              [`Publication changes:\n${review.publicationDiff}`],
              [`Workspace changes:\n${review.workspaceDiff}`],
            ],
            statuses: [],
          }
        : {
            messages: [],
            statuses: [
              ['Publication: 1 added, 0 modified, 0 deleted'],
              ['Workspace: 0 added, 1 modified, 0 deleted'],
            ],
          },
    );
  },
);

it.each([false, true])('shows the selected review detail with verbose=%s', (verbose) => {
  reportUpgradeFiles(
    {
      publicationDiff: '-old\n+new',
      workspaceDiff: '+local',
      publicationSummary: '1 modified',
      workspaceSummary: '1 added',
    },
    { verbose },
  );
  expect({
    messages: vi.mocked(clack.log.message).mock.calls,
    statuses: vi.mocked(clack.log.step).mock.calls,
  }).toEqual(
    verbose
      ? {
          messages: [['Publication changes:\n-old\n+new'], ['Workspace changes:\n+local']],
          statuses: [],
        }
      : {
          messages: [],
          statuses: [['Publication: 1 modified'], ['Workspace: 1 added']],
        },
  );
});

it.each([false, true])('combines identical diffs with verbose=%s', (verbose) => {
  reportUpgradeFiles(
    {
      publicationDiff: 'same diff',
      workspaceDiff: 'same diff',
      publicationSummary: '1 modified',
      workspaceSummary: '1 modified',
    },
    { verbose },
  );
  expect({
    messages: vi.mocked(clack.log.message).mock.calls,
    statuses: vi.mocked(clack.log.step).mock.calls,
  }).toEqual(
    verbose
      ? {
          messages: [['Publication and workspace changes:\nsame diff']],
          statuses: [],
        }
      : { messages: [], statuses: [['Publication and workspace: 1 modified']] },
  );
});

it('keeps different diffs separate even when the counts and visible paths match', () => {
  reportUpgradeFiles(
    {
      publicationDiff: 'first',
      workspaceDiff: 'different',
      publicationSummary: '1 modified',
      workspaceSummary: '1 modified',
    },
    { verbose: false },
  );
  expect(vi.mocked(clack.log.step).mock.calls).toEqual([
    ['Publication: 1 modified'],
    ['Workspace: 1 modified'],
  ]);
});
