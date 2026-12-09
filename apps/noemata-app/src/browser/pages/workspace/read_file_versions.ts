import { textContents } from '@noemata/cwd/file_system';
import { fileContentsFromDTO } from '@noemata/cwd-api-client/file_contents_dto.ts';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type { EditorWorkingDirectory } from '../../workspace/editor_working_directory.ts';

/** A path and its draft and latest revision hashes; a hash is `null` when that version has no file. */
export interface FileVersionEntry {
  path: string;
  draft: string | null;
  revision: string | null;
}

/** The text of both versions of a path. A version is `null` when that side has no file. */
export interface FileVersions {
  path: string;
  published: string | null;
  draft: string | null;
}

/**
 * Reads the published and saved draft versions of each entry. Reads the
 * published versions in one request and rejects if either read fails.
 */
export async function readFileVersions(
  client: APIClient,
  workingDirectory: EditorWorkingDirectory,
  entries: readonly FileVersionEntry[],
  signal: AbortSignal,
): Promise<FileVersions[]> {
  const readPublished = async () => {
    const published = entries.flatMap(({ path, revision }) =>
      revision === null ? [] : [{ path, hash: revision }],
    );
    if (published.length === 0) {
      return new Map<string, string>();
    }
    const { data } = await client.post('/internal/deployment/read', {
      json: { entries: published },
      signal,
    });
    return new Map(
      data.results.map((result) => {
        if ('error' in result) {
          throw new Error(result.error.message);
        }
        return [result.file.path, textContents(fileContentsFromDTO(result.file.contents))] as const;
      }),
    );
  };
  const [published, drafts] = await Promise.all([
    readPublished(),
    Promise.all(
      entries.map(async ({ path, draft }) =>
        draft === null ? null : textContents((await workingDirectory.read({ path })).contents),
      ),
    ),
  ]);
  return entries.map(({ path }, index) => ({
    path,
    published: published.get(path) ?? null,
    draft: drafts[index] ?? null,
  }));
}
