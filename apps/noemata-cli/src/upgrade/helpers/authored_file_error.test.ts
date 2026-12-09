import { expect, it } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import { AuthoredFileError } from './authored_file_error.ts';

it.each(['\n', '\r\n'])('locates array members and escaped keys with %j newlines', (newline) => {
  const file = withHash({
    path: '@frames/test.page.json',
    contents: {
      string: ['{', '  "a~/b": [', '    { "id": "old", "route": "new" }', '  ]', '}'].join(newline),
    },
  });
  expect(new AuthoredFileError(file, ['a~/b', 0], 'Choose one route.').message).toBe(
    '@frames/test.page.json:3:5: Choose one route.',
  );
});

it('locates the nearest original ancestor of a field introduced by a migration', () => {
  const file = withHash({
    path: '@frames/test.page.json',
    contents: { string: '{\n  "page": { "@block/table": {} }\n}' },
  });
  expect(
    new AuthoredFileError(file, ['page', '@block/table', 'row_trigger'], 'Conflict.').message,
  ).toBe('@frames/test.page.json:2:29: Conflict.');
});
