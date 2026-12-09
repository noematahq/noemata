import { NotebookCellDocument } from '../../../../document/source_document.ts';
import { markdownCells } from './markdown_cells.ts';

/**
 * Returns workspace paths for template files referenced by `block` cells in
 * Markdown `text`, resolved against the notebook at `path`. Cells that fail
 * to parse contribute no paths.
 */
export function notebookTemplateFiles(text: string, path: string): Set<string> {
  const files = new Set<string>();
  for (const cell of markdownCells(text)) {
    if (cell.lang !== 'block') {
      continue;
    }
    let document: NotebookCellDocument;
    try {
      document = NotebookCellDocument.fromText(cell.source, { path });
    } catch {
      continue;
    }
    for (const file of document.refs.templateFiles) {
      files.add(file);
    }
  }
  return files;
}
