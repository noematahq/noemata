import { describe, expect, test } from 'vitest';
import { markdownCells, stripFrontmatter, replaceCellSources } from './markdown_cells.ts';

describe('stripFrontmatter', () => {
  test('removes leading YAML frontmatter', () => {
    const text = ['---', "title: 'Hello'", 'description: World', '---', '', '# Body'].join('\n');
    expect(stripFrontmatter(text)).toBe('# Body');
  });

  test('leaves a document without frontmatter untouched', () => {
    expect(stripFrontmatter('# Title\n\nProse.')).toBe('# Title\n\nProse.');
  });

  test('only strips frontmatter at the very start', () => {
    const text = ['# Title', '', '---', 'not: frontmatter', '---'].join('\n');
    expect(stripFrontmatter(text)).toBe(text);
  });
});

describe('markdownCells', () => {
  test('returns no cells for cell-free Markdown', () => {
    expect(markdownCells('# Title\n\nA paragraph.')).toEqual([]);
  });

  test('returns each top-level ```block / ```sql cell in document order', () => {
    const text = [
      'Intro prose.',
      '',
      '```block',
      '{ "@block/stat": { "title": "Count" } }',
      '```',
      '',
      'Outro prose.',
      '',
      '```sql',
      'SELECT count() FROM spans',
      '```',
    ].join('\n');

    expect(markdownCells(text)).toEqual([
      { source: '{ "@block/stat": { "title": "Count" } }', lang: 'block', meta: {} },
      { source: 'SELECT count() FROM spans', lang: 'sql', meta: {} },
    ]);
  });

  test('parses fence metadata from the info string', () => {
    const text = [
      '```sql title="Count" frame="services/checkout" from="A" to="B"',
      'SELECT 1',
      '```',
    ].join('\n');

    expect(markdownCells(text)).toEqual([
      {
        source: 'SELECT 1',
        lang: 'sql',
        meta: { title: 'Count', frame: 'services/checkout', from: 'A', to: 'B' },
      },
    ]);
  });

  test('ignores unknown-language fences and nested cell fences', () => {
    const text = [
      '```json',
      '{ "a": 1 }',
      '```',
      '',
      '- item',
      '  ```block',
      '  nested',
      '  ```',
    ].join('\n');
    expect(markdownCells(text)).toEqual([]);
  });
});

describe('replaceCellSources', () => {
  test('replaces the bodies of the cells the callback rewrites and keeps every other line', () => {
    const text = [
      'Intro.',
      '```block title="A"',
      '{ "a": 1 }',
      '```',
      '',
      '```sql',
      'SELECT 1',
      '```',
      '',
      '```block',
      '{',
      '  "b": 2',
      '}',
      '```',
      'Outro.',
    ].join('\n');

    const result = replaceCellSources(text, (cell) =>
      cell.lang === 'block' && cell.source.includes('"b"') ? '{ "b": 3 }' : null,
    );

    expect(result.split('\n')).toEqual([
      'Intro.',
      '```block title="A"',
      '{ "a": 1 }',
      '```',
      '',
      '```sql',
      'SELECT 1',
      '```',
      '',
      '```block',
      '{ "b": 3 }',
      '```',
      'Outro.',
    ]);
  });

  test('returns the text unchanged when no cell is rewritten', () => {
    const text = '```block\n{}\n```';
    expect(replaceCellSources(text, () => null)).toBe(text);
  });
});
