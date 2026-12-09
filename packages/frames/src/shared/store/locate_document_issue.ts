import type { SourceLocatableDocument } from '../document/source_document.ts';
import type { DocumentIssue, FrameValidationIssue } from './frame_store_errors.ts';

/**
 * Returns `issue` with the workspace file, line, and column of its pointer.
 *
 * Uses the source document that authored the pointer. For a merged base and
 * overlay, lookup checks the outermost overlay before the base. If the pointer
 * has no node, the issue uses the nearest ancestor location. If no ancestor
 * resolves, the function uses line 1, column 1 of `document`.
 *
 * Includes a source excerpt when the pointer resolves to a non-root node and
 * `snippets` is true. Set `snippets` to false for files that may contain
 * credentials.
 */
export function locateDocumentIssue<T extends Pick<DocumentIssue, 'pointer' | 'message'>>(
  document: SourceLocatableDocument,
  issue: T,
  snippets: boolean,
): T & Pick<FrameValidationIssue, 'path' | 'line' | 'column' | 'snippet'> {
  // The last source document is the outermost overlay.
  const sources = [...document.sourceDocuments()].reverse();
  for (const pointer of selfAndAncestors(issue.pointer)) {
    for (const source of sources) {
      const location = source.getLocation(pointer);
      if (location !== undefined) {
        return {
          ...issue,
          path: source.path,
          line: location.line,
          column: location.column,
          // An excerpt of an ancestor or of the whole file shows nothing about the issue.
          snippet:
            snippets && pointer === issue.pointer && pointer !== ''
              ? source.formatSnippet(pointer)
              : null,
        };
      }
    }
  }
  return { ...issue, path: document.path, line: 1, column: 1, snippet: null };
}

/** Returns `pointer` and each of its ancestor pointers, ending with the root pointer `''`. */
function selfAndAncestors(pointer: string): string[] {
  const segments = pointer.split('/');
  return segments.map((_, index) => segments.slice(0, segments.length - index).join('/'));
}
