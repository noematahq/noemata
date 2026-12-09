// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { Editor } from '@tiptap/core';
import { NotebookBlock } from './block_node.ts';
import { mdSchema, proseExtensions } from './extensions.ts';
import { HeadingIds, headingIds } from './heading_ids.ts';
import { parseMarkdownToDoc } from './parse.ts';
import { serializeDocToMarkdown } from './serialize.ts';
import { StaticProse } from './static_prose.tsx';

const MARKDOWN = [
  '# Database resources',
  '',
  '## Estimates',
  '',
  'Text.',
  '',
  '## How `resource suggest` works!',
  '',
  '> ### Estimates',
  '',
  '## Größe & Kosten (v2.1)',
  '',
].join('\n');

const IDS = [
  'database-resources',
  'estimates',
  'how-resource-suggest-works',
  'estimates-1',
  'größe--kosten-v21',
];

/** The `id` of each heading element under `root`, in document order. */
function renderedIds(root: Element): string[] {
  return [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((heading) => heading.id);
}

afterEach(cleanup);

describe('headingIds', () => {
  it('slugs heading text like the website docs and suffixes repeated slugs', () => {
    const doc = parseMarkdownToDoc(mdSchema, MARKDOWN, { cells: true });
    expect(headingIds(doc).map(({ id }) => id)).toEqual(IDS);
  });
});

describe('StaticProse', () => {
  it('renders each heading with its slug id', () => {
    const { container } = render(<StaticProse text={MARKDOWN} cells={false} anchors />);
    expect(renderedIds(container)).toEqual(IDS);
  });

  it('renders headings without ids when anchors is false', () => {
    const { container } = render(<StaticProse text={MARKDOWN} cells={false} anchors={false} />);
    expect(renderedIds(container)).toEqual(['', '', '', '', '']);
  });
});

describe('HeadingIds', () => {
  it('sets heading ids in the editor without changing the serialized Markdown', () => {
    const content = parseMarkdownToDoc(mdSchema, MARKDOWN, { cells: true });
    const editor = new Editor({
      extensions: [...proseExtensions, HeadingIds, NotebookBlock],
      content: content.toJSON(),
    });

    expect(renderedIds(editor.view.dom)).toEqual(IDS);
    expect(serializeDocToMarkdown(editor.state.doc)).toBe(serializeDocToMarkdown(content));

    editor.commands.insertContentAt(1, 'New ');
    expect(renderedIds(editor.view.dom)[0]).toBe('new-database-resources');
    expect(serializeDocToMarkdown(editor.state.doc)).toMatch(/^# New Database resources\n/);

    editor.destroy();
  });
});
