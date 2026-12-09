// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { applyExternalMergeToEditor } from './apply_external_merge.ts';
import { extensions, mdSchema } from './extensions.ts';
import { parseMarkdownToDoc } from './parse.ts';
import { serializeDocToMarkdown } from './serialize.ts';

const BASE = `# Report

Intro prose.

\`\`\`block
{ "@block/stat": { "value": 1 } }
\`\`\`

Outro prose.`;

const AGENT_BLOCK_EDIT = BASE.replace('"value": 1', '"value": 42');
const USER_PROSE_EDIT = BASE.replace('Intro prose.', 'Intro prose, with a user note.');
const USER_BLOCK_EDIT = BASE.replace('"value": 1', '"value": 99');

let editors: Editor[] = [];

function makeEditor(markdown: string): Editor {
  const editor = new Editor({
    element: document.createElement('div'),
    extensions,
    content: parseMarkdownToDoc(mdSchema, markdown, { cells: true }).toJSON(),
  });
  editors.push(editor);
  return editor;
}

function childStart(node: ProseMirrorNode, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i++) {
    pos += node.child(i).nodeSize;
  }
  return pos;
}

afterEach(() => {
  editors.forEach((editor) => editor.destroy());
  editors = [];
});

describe('applyExternalMergeToEditor', () => {
  it('dispatches the agent’s block edit into the live doc and keeps the user’s cursor', () => {
    const editor = makeEditor(USER_PROSE_EDIT);
    const caret = childStart(editor.state.doc, 1) + 1; // inside the intro paragraph
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, caret)),
    );

    const conflicts = applyExternalMergeToEditor(editor, BASE, AGENT_BLOCK_EDIT);

    expect(conflicts).toBe(0);
    const merged = serializeDocToMarkdown(editor.state.doc);
    expect(merged).toContain('Intro prose, with a user note.');
    expect(merged).toContain('"value": 42');
    expect(editor.state.selection.from).toBe(caret); // cursor unchanged by a later-block edit
  });

  it('keeps the user’s version and reports a conflict when both edit the same block', () => {
    const editor = makeEditor(USER_BLOCK_EDIT);

    const conflicts = applyExternalMergeToEditor(editor, BASE, AGENT_BLOCK_EDIT);

    expect(conflicts).toBe(1);
    const merged = serializeDocToMarkdown(editor.state.doc);
    expect(merged).toContain('"value": 99');
    expect(merged).not.toContain('"value": 42');
  });
});
