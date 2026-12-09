import { useEffect, useState } from 'react';
import * as Y from 'yjs';

/**
 * A Yjs doc seeded with the cell source; backs the embedded source editor.
 *
 * Reconciles the Yjs text back to `source` whenever they diverge, so an external
 * change to the node (e.g. an agent rewriting the `.md`, three-way merged into
 * `source` by the notebook edit handle) reaches the live editor. The cell's own
 * debounced mirror writes the same text it already holds, so this is a no-op echo
 * for local edits. A whole-buffer replace is fine because external edits are rare
 * and usually land on an idle cell.
 */
export function useSourceDoc(source: string): Y.Doc {
  const [doc] = useState(() => {
    const created = new Y.Doc();
    created.getText('root').insert(0, source);
    return created;
  });
  useEffect(() => {
    return () => doc.destroy();
  }, [doc]);
  useEffect(() => {
    const ytext = doc.getText('root');
    if (ytext.toString() !== source) {
      doc.transact(() => {
        ytext.delete(0, ytext.length);
        ytext.insert(0, source);
      });
    }
  }, [doc, source]);
  return doc;
}
