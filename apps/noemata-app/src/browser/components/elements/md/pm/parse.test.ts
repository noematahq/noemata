import { describe, expect, it } from 'vitest';
import { mdSchema } from './extensions.ts';
import { NOTEBOOK_BLOCK } from './constants.ts';
import { parseMarkdownToDoc } from './parse.ts';

const MARKDOWN = [
  '```block',
  '{"@block/stat":{"value":1}}',
  '```',
  '',
  '```sql',
  'SELECT 1',
  '```',
].join('\n');

/** The type and text of each top-level node of the parsed document. */
function topLevel(cells: boolean): string[] {
  const doc = parseMarkdownToDoc(mdSchema, MARKDOWN, { cells });
  return doc.content.content.map((node) => `${node.type.name}: ${node.textContent}`);
}

describe('parseMarkdownToDoc', () => {
  it('parses top-level block and sql fences as cells', () => {
    expect(topLevel(true)).toEqual([`${NOTEBOOK_BLOCK}: `, `${NOTEBOOK_BLOCK}: `]);
  });

  it('parses block and sql fences as code blocks with cells: false', () => {
    expect(topLevel(false)).toEqual([
      'codeBlock: {"@block/stat":{"value":1}}',
      'codeBlock: SELECT 1',
    ]);
  });
});
