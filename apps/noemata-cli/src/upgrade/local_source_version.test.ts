import { expect, it } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import { ambiguousSourceVersion } from './local_source_version.ts';

const file = (value: unknown) =>
  withHash({ path: '@frames/custom.page.json', contents: { string: JSON.stringify(value) } });

it('refuses to guess the meaning of row links without a source version after a shared upgrade', () => {
  const link = { frame: { id: 'details' } };
  expect(() => ambiguousSourceVersion(file({ '@block/table': { link } }), 5, 13)).toThrow(
    'no recorded source version',
  );
  expect(() =>
    ambiguousSourceVersion(file({ '@block/table': { link, row_trigger: { link } } }), 5, 13),
  ).toThrow('no recorded source version');
  expect(ambiguousSourceVersion(file({ '@block/table': { row_trigger: { link } } }), 5, 13)).toBe(
    13,
  );
  expect(ambiguousSourceVersion(file({ '@block/table': { link } }), 13, 13)).toBe(13);
});
