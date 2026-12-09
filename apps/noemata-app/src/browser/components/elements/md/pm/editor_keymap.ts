import { Extension } from '@tiptap/core';
import { newlineInCode } from '@tiptap/pm/commands';
import { cellFenceLang } from '@noemata/frames/shared/blocks/nodes/blocks/md/markdown_cells.ts';
import { signalBlockCreated } from './block_focus_signal.ts';
import type { NotebookBlockPrefill } from './block_node.ts';
import { NOTEBOOK_BLOCK } from './constants.ts';

/** Attributes for a block created via the fence when the host gives no prefill. */
const EMPTY_PREFILL: NotebookBlockPrefill = { source: '{}' };

export interface EditorKeymapOptions {
  /** Attributes to prefill a block created via the fence (frame/time snapshot). */
  getPrefill?: () => NotebookBlockPrefill;
}

/**
 * Editor key handling that overrides StarterKit defaults. Runs at a higher
 * priority so its bindings win when a key is bound by several extensions.
 */
export const EditorKeymap = Extension.create<EditorKeymapOptions>({
  name: 'notebookKeymap',
  priority: 1000,

  addOptions() {
    return {};
  },

  addKeyboardShortcuts() {
    return {
      // Pressing Enter on a line that is just "```block" or "```sql" inserts a
      // live cell of that language (prefilled with the host's frame/window and
      // focused on its source editor) instead of splitting the paragraph.
      Enter: ({ editor }) => {
        const { $from, empty } = editor.state.selection;
        const trimmed =
          empty && $from.parent.type.name === 'paragraph' ? $from.parent.textContent.trim() : '';
        const lang = trimmed.startsWith('```') ? cellFenceLang(trimmed.slice(3)) : null;
        // Only an exact "```<lang>" line triggers — trailing text falls through.
        if (!lang || trimmed !== '```' + lang) {
          return false;
        }
        const notebookType = editor.state.schema.nodes[NOTEBOOK_BLOCK];
        if (!notebookType) {
          return false;
        }
        const prefill = this.options.getPrefill?.() ?? EMPTY_PREFILL;
        // The prefill's `{}` body suits a block; a SQL cell starts blank.
        const source = lang === 'sql' ? '' : prefill.source;
        const tr = editor.state.tr.replaceWith(
          $from.before(),
          $from.after(),
          // Seed `ranSource` to the initial body so typing into the fresh cell
          // doesn't re-run until the user explicitly runs it.
          notebookType.create({ ...prefill, source, ranSource: source, lang }),
        );
        // Signal before dispatch: the node view can mount synchronously during
        // dispatch and consume the signal, so it must already be set.
        signalBlockCreated();
        editor.view.dispatch(tr);
        return true;
      },

      // In a code block, Shift-Enter inserts a newline instead of escaping the
      // block (StarterKit's hard-break maps it to `exitCode`). Outside a code
      // block it falls through to the default (a soft line break).
      'Shift-Enter': ({ editor }) => {
        if (!editor.isActive('codeBlock')) {
          return false;
        }
        return newlineInCode(editor.state, editor.view.dispatch);
      },
    };
  },
});
