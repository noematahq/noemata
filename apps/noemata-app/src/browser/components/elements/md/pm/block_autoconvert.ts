import { Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import {
  cellFenceLang,
  type CellLang,
} from '@noemata/frames/shared/blocks/nodes/blocks/md/markdown_cells.ts';
import type { NotebookBlockPrefill } from './block_node.ts';
import { prefillMetaAttrs } from './prefill_meta.ts';
import { signalBlockCreated } from './block_focus_signal.ts';
import { NOTEBOOK_BLOCK } from './constants.ts';

export interface NotebookBlockAutoConvertOptions {
  /**
   * The host's new-cell prefill, read at conversion time so a typed/pasted fence
   * inherits the current view's frame + time window as fence metadata — the same
   * snapshot the Enter-on-fence shortcut applies. Only the metadata is taken; the
   * converted cell keeps the source the user typed.
   */
  getPrefill?: () => NotebookBlockPrefill;
}

const FENCE_LINE = /^\s*```+\s*$/;

/** Drop stray opening/closing fence lines a user typed inside the code block. */
function cleanSource(text: string): string {
  return text
    .split('\n')
    .filter((line) => !FENCE_LINE.test(line))
    .join('\n')
    .trim();
}

/**
 * Turns a ```block / ```sql code block into a live notebook cell as soon as it
 * appears — so typing a cell fence (which StarterKit first makes a code block in
 * that language) immediately becomes the editable cell, the same `notebook_block`
 * node a parsed fence becomes, inheriting the host view's frame + window as fence
 * metadata (see {@link NotebookBlockAutoConvertOptions.getPrefill}). The cell's
 * own source editor takes over from there. Keeping these in sync with the
 * parser's cell set also keeps the editor's cells index-aligned with the
 * reducer's outputs.
 */
export const NotebookBlockAutoConvert = Extension.create<NotebookBlockAutoConvertOptions>({
  name: 'notebookBlockAutoConvert',

  addOptions() {
    return {};
  },

  addProseMirrorPlugins() {
    const getPrefill = this.options.getPrefill;
    return [
      new Plugin({
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some((tr) => tr.docChanged)) {
            return null;
          }
          const notebookType = newState.schema.nodes[NOTEBOOK_BLOCK];
          if (!notebookType) {
            return null;
          }

          const targets: { start: number; end: number; source: string; lang: CellLang }[] = [];
          newState.doc.descendants((node, pos) => {
            const lang =
              node.type.name === 'codeBlock' && typeof node.attrs.language === 'string'
                ? cellFenceLang(node.attrs.language)
                : null;
            if (lang !== null) {
              targets.push({
                start: pos,
                end: pos + node.nodeSize,
                source: cleanSource(node.textContent),
                lang,
              });
            }
            return true;
          });
          if (targets.length === 0) {
            return null;
          }

          // Snapshot the host's current view once for this batch, so every cell
          // converted in it inherits the same frame + window as fence metadata.
          const meta = prefillMetaAttrs(getPrefill?.());

          const tr = newState.tr;
          // Apply back-to-front so earlier replacements don't shift later offsets.
          for (const target of targets.reverse()) {
            tr.replaceWith(
              target.start,
              target.end,
              // Seed `ranSource` to the converted body so the cell renders it
              // immediately; later edits wait for an explicit run.
              notebookType.create({
                source: target.source,
                ranSource: target.source,
                lang: target.lang,
                ...meta,
              }),
            );
          }
          signalBlockCreated();
          return tr;
        },
      }),
    ];
  },
});
