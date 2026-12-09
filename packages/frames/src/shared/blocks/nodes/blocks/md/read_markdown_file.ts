import { map, type Observable } from 'rxjs';
import { watchWorkspaceFile, type WorkspaceFileSource } from '../../watch_workspace_file.ts';
import { MarkdownFileError } from './md_errors.ts';

/**
 * Reads a workspace Markdown file and emits its contents again when its
 * revision changes. Rejects paths outside the workspace, binary files, and
 * local files under a shared render root.
 */
export function readMarkdownFile(source: WorkspaceFileSource, file: string): Observable<string> {
  return watchWorkspaceFile(
    source,
    file,
    (message, options) => new MarkdownFileError(message, options),
  ).pipe(
    map((contents) => {
      if (!('string' in contents)) {
        throw new MarkdownFileError(`file "${file}" is binary`);
      }
      return contents.string;
    }),
  );
}
