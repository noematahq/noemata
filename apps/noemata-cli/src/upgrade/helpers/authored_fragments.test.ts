import { expect, it } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import { AuthoredFileError } from './authored_file_error.ts';
import { editAuthoredFragments } from './authored_fragments.ts';

it('reports an error in a block cell at the Markdown text that holds the cell', () => {
  const text = JSON.stringify(
    { page: { '@block/md': '# Title\n\n```block\n{ "@block/text": "a" }\n```' } },
    null,
    2,
  );
  const file = withHash({ path: '@frames/services/index.page.json', contents: { string: text } });
  expect(() =>
    editAuthoredFragments(file, ({ key, path }) => {
      if (key === '@block/text') {
        throw new AuthoredFileError(file, path, 'conflict.');
      }
    }),
  ).toThrow(
    expect.objectContaining({
      nodePath: ['page', '@block/md'],
      detail: 'in a block cell: conflict.',
    }),
  );
});
