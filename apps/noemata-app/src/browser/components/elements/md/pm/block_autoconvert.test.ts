import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import type { NotebookBlockPrefill } from './block_node.ts';
import { NotebookBlockAutoConvert } from './block_autoconvert.ts';
import { NOTEBOOK_BLOCK } from './constants.ts';
import { extensions } from './extensions.ts';
import { prefillMetaAttrs } from './prefill_meta.ts';

/** A headless editor wired with the auto-convert plugin and the given prefill. */
function editorWithPrefill(getPrefill?: () => NotebookBlockPrefill): Editor {
  return new Editor({
    element: document.createElement('div'),
    extensions: [...extensions, NotebookBlockAutoConvert.configure({ getPrefill })],
    content: '',
  });
}

/** Attributes of the document's single converted cell. */
function cellAttrs(editor: Editor): Record<string, unknown> {
  const node = editor.state.doc.child(0);
  expect(node.type.name).toBe(NOTEBOOK_BLOCK);
  return node.attrs;
}

describe('prefillMetaAttrs', () => {
  it('keeps only the set frame/window keys and drops the body', () => {
    expect(prefillMetaAttrs(undefined)).toEqual({});
    expect(prefillMetaAttrs({ source: '{}' })).toEqual({});
    expect(prefillMetaAttrs({ source: '{}', frame: 'f', from: 'A', to: 'B' })).toEqual({
      frame: 'f',
      from: 'A',
      to: 'B',
    });
  });
});

describe('NotebookBlockAutoConvert', () => {
  it('converts a typed ```sql code block into a SQL cell, keeping the source', () => {
    const editor = editorWithPrefill();
    editor.commands.insertContent({
      type: 'codeBlock',
      attrs: { language: 'sql' },
      content: [{ type: 'text', text: 'SELECT 1' }],
    });
    expect(cellAttrs(editor)).toMatchObject({ source: 'SELECT 1', lang: 'sql' });
    editor.destroy();
  });

  it('injects the host prefill frame + window as fence metadata', () => {
    const editor = editorWithPrefill(() => ({
      source: '{}',
      frame: 'services/checkout',
      from: 'A',
      to: 'B',
    }));
    editor.commands.insertContent({
      type: 'codeBlock',
      attrs: { language: 'sql' },
      content: [{ type: 'text', text: 'SELECT 1' }],
    });
    expect(cellAttrs(editor)).toMatchObject({
      source: 'SELECT 1',
      lang: 'sql',
      frame: 'services/checkout',
      from: 'A',
      to: 'B',
    });
    editor.destroy();
  });

  it('leaves a ```block code block as a block cell with no metadata when no prefill', () => {
    const editor = editorWithPrefill();
    editor.commands.insertContent({
      type: 'codeBlock',
      attrs: { language: 'block' },
      content: [{ type: 'text', text: '{ "@block/md": "hi" }' }],
    });
    expect(cellAttrs(editor)).toMatchObject({
      source: '{ "@block/md": "hi" }',
      lang: 'block',
      frame: null,
      from: null,
      to: null,
    });
    editor.destroy();
  });
});
