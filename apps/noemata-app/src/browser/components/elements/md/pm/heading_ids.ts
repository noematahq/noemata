import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import GithubSlugger from 'github-slugger';

/** A heading in a document, with its position and anchor id. */
export interface HeadingId {
  node: ProseMirrorNode;
  pos: number;
  id: string;
}

/**
 * Returns each heading in `doc` with its document position and an anchor ID
 * generated from its text by `github-slugger`. Repeated slugs get `-1`, `-2`,
 * and later numeric suffixes. Astro's `rehypeHeadingIds` uses the same slugger
 * for website docs.
 */
export function headingIds(doc: ProseMirrorNode): HeadingId[] {
  const slugger = new GithubSlugger();
  const headings: HeadingId[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'heading') {
      return true;
    }
    headings.push({ node, pos, id: slugger.slug(node.textContent) });
    return false;
  });
  return headings;
}

function headingDecorations(doc: ProseMirrorNode): DecorationSet {
  return DecorationSet.create(
    doc,
    headingIds(doc).map(({ node, pos, id }) => Decoration.node(pos, pos + node.nodeSize, { id })),
  );
}

const headingIdsKey = new PluginKey<DecorationSet>('headingIds');

/**
 * Sets each heading's `id` in the editor through node decorations. The ids are
 * recomputed from the document on every change and are not node attributes, so
 * they never reach the serialized Markdown.
 */
export const HeadingIds = Extension.create({
  name: 'headingIds',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: headingIdsKey,
        state: {
          init: (_, state) => headingDecorations(state.doc),
          apply: (tr, decorations) => (tr.docChanged ? headingDecorations(tr.doc) : decorations),
        },
        props: {
          decorations: (state) => headingIdsKey.getState(state),
        },
      }),
    ];
  },
});
