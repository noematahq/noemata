import { expect, it } from 'vitest';
import { textContents, withHash, type File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { upgradeBlockForeach } from './0014_block_foreach.ts';

const file = (value: unknown, path = '@frames/services/index.page.json') =>
  withHash({ path, contents: { string: JSON.stringify(value) } });

const parsed = (result: File): unknown => JSON.parse(textContents(result.contents));

it('converts nested @block/for blocks to fragment variants and keeps their context keys', () => {
  const before = file({
    page: {
      '@block/for': {
        each: { '@expr/get_context': 'services' },
        as: 'service',
        block: {
          '@block/for': {
            each: { '@expr/get': 'service.pods' },
            index_as: 'i',
            '@block/text': { text: { '@expr/handlebars': '{{i}}: {{item.name}}' } },
          },
        },
      },
    },
  });
  const after = upgradeBlockForeach(before, 15);
  expect(parsed(after)).toEqual({
    page: {
      '@block/foreach': {
        fragment: {
          from: { '@expr/get_context': 'services' },
          as: { row: 'service', index: 'index' },
          block: {
            '@block/foreach': {
              fragment: {
                from: { '@expr/get': 'service.pods' },
                as: { row: 'item', index: 'i' },
                '@block/text': { text: { '@expr/handlebars': '{{i}}: {{item.name}}' } },
              },
            },
          },
        },
      },
    },
  });
  expect(upgradeBlockForeach(after, 15)).toEqual(after);
});

it('wraps a string `each` in an array, so `from` does not read it as a table name', () => {
  const before = file({ page: { '@block/for': { each: 'only', '@block/text': 'x' } } });
  expect(parsed(upgradeBlockForeach(before, 15))).toEqual({
    page: {
      '@block/foreach': {
        fragment: { from: ['only'], as: { row: 'item', index: 'index' }, '@block/text': 'x' },
      },
    },
  });
});

it('converts @block/for inside template declarations', () => {
  const before = file(
    {
      templates: {
        block: {
          list: { '@block/for': { each: [1, 2], '@block/text': 'x' } },
        },
      },
    },
    '@frames/services/list.templates.json',
  );
  expect(parsed(upgradeBlockForeach(before, 15))).toEqual({
    templates: {
      block: {
        list: {
          '@block/foreach': {
            fragment: { from: [1, 2], as: { row: 'item', index: 'index' }, '@block/text': 'x' },
          },
        },
      },
    },
  });
});

it('refuses a fragment that sets both @block/for and @block/foreach', () => {
  const before = file({
    page: {
      '@block/for': { each: [1], '@block/text': 'x' },
      '@block/foreach': { fragment: { from: [1], '@block/text': 'y' } },
    },
  });
  expect(() => upgradeBlockForeach(before, 15)).toThrow(AuthoredFileError);
});

it('leaves files at a later schema version unchanged', () => {
  const before = file({ page: { '@block/for': { each: [1], '@block/text': 'x' } } });
  expect(upgradeBlockForeach(before, 16)).toBe(before);
});
