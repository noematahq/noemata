import { expect, it } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import { upgradeDiff, upgradeSummary } from './upgrade_review.ts';

it('includes additions, edits, and deletions in the review', () => {
  const file = (path: string, string: string) => withHash({ path, contents: { string } });
  const review = upgradeDiff(
    [file('removed.md', 'removed\n'), file('edited.md', 'old\n')],
    [file('added.md', 'added\n'), file('edited.md', 'new\n')],
  );
  expect(review).toContain('+added');
  expect(review).toContain('-removed');
  expect(review).toContain('-old\n+new');
});

it('counts additions, deletions and binary edits without printing file contents', () => {
  const file = (path: string, string: string) => withHash({ path, contents: { string } });
  expect(
    upgradeSummary(
      [file('deleted', 'old'), file('edited', 'old'), file('same', 'same')],
      [
        file('added', 'new'),
        withHash({ path: 'edited', contents: { binary: new Uint8Array([1]) } }),
        file('same', 'same'),
      ],
    ),
  ).toBe('1 added, 1 modified, 1 deleted');
  expect(upgradeSummary([file('same', 'same')], [file('same', 'same')])).toBe('No file changes.');
});

it('summarizes large file lists in one line', () => {
  const files = Array.from({ length: 12 }, (_, i) =>
    withHash({ path: `${i}`, contents: { string: 'new' } }),
  );
  expect(upgradeSummary([], files)).toBe('12 added, 0 modified, 0 deleted');
});
