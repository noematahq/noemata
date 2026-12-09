import { expect, it } from 'vitest';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { upgradeTableColumnSubtitles } from './0007_table_column_subtitles.ts';

const file = (value: unknown, path = '@frames/services/index.page.json') =>
  withHash({ path, contents: { string: JSON.stringify(value) } });

const page = (block: unknown) => ({ page: { '@block/column': { items: [block] } } });

it('renames value-column descriptions in tables and key-value sections exactly once', () => {
  const before = file(
    page({
      '@block/column': {
        items: [
          {
            '@block/table': {
              columns: [
                { title: 'Service', value: 'ServiceName', description: 'Owner' },
                { title: 'Owner', template: '{{Owner}}' },
                'Latency',
              ],
            },
          },
          {
            '@block/kv': {
              sections: [{ title: 'Facts', columns: [{ value: 'Host', description: 'Region' }] }],
            },
          },
        ],
      },
    }),
  );
  const after = upgradeTableColumnSubtitles(before, 14);
  expect(JSON.parse(textContents(after.contents))).toEqual(
    page({
      '@block/column': {
        items: [
          {
            '@block/table': {
              columns: [
                { title: 'Service', value: 'ServiceName', subtitle: 'Owner' },
                { title: 'Owner', template: '{{Owner}}' },
                'Latency',
              ],
            },
          },
          {
            '@block/kv': {
              sections: [{ title: 'Facts', columns: [{ value: 'Host', subtitle: 'Region' }] }],
            },
          },
        ],
      },
    }),
  );
  expect(upgradeTableColumnSubtitles(after, 14)).toEqual(after);
});

it('leaves files at schema version 15, where `description` is a header tooltip', () => {
  const current = file(
    page({ '@block/table': { columns: [{ value: 'ServiceName', description: 'Service name' }] } }),
  );
  expect(upgradeTableColumnSubtitles(current, 15)).toBe(current);
});

it('converts columns in template declarations', () => {
  const before = file(
    {
      templates: {
        blocks: {
          services: {
            reference: { '@block/table': { columns: [{ value: 'Name', description: 'Frame' }] } },
          },
        },
      },
    },
    '@frames/services.templates.json',
  );
  expect(JSON.parse(textContents(upgradeTableColumnSubtitles(before, 14).contents))).toEqual({
    templates: {
      blocks: {
        services: {
          reference: { '@block/table': { columns: [{ value: 'Name', subtitle: 'Frame' }] } },
        },
      },
    },
  });
});

it('refuses a column that sets both `description` and `subtitle`', () => {
  expect(() =>
    upgradeTableColumnSubtitles(
      file(
        page({
          '@block/table': { columns: [{ value: 'Name', description: 'A', subtitle: 'B' }] },
        }),
      ),
      14,
    ),
  ).toThrow('both `description` and `subtitle`');
});
