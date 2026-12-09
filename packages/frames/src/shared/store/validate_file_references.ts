import { escapePointerSegment } from '@noemata/cwd/json';
import { AUTHORED_FILE_FIELDS } from '../document/authored_file_fields.ts';
import type { SourceDocument } from '../document/source_document.ts';
import type { DocumentIssue } from './frame_store_errors.ts';

/**
 * Returns a `missing_ref_target` issue for each literal file path in
 * `@expr/from_arrow`, `@expr/from_csv`, `@expr/from_json`, and `@block/md`
 * for which `isMissing` returns `true`. Materialization has already resolved
 * the paths to workspace paths, so the check reads them as written.
 */
export function missingFileIssues(
  document: Pick<SourceDocument<unknown>, 'getFragments'>,
  isMissing: (path: string) => boolean,
): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  for (const [pointer, fragment] of document.getFragments()) {
    for (const [key, fileOf] of Object.entries(AUTHORED_FILE_FIELDS)) {
      if (!(key in fragment)) {
        continue;
      }
      const file = fileOf((fragment as Record<string, unknown>)[key]);
      if (file !== null && isMissing(file)) {
        issues.push({
          kind: 'missing_ref_target',
          message: `References missing file "${file}"`,
          pointer: `${pointer}/${escapePointerSegment(key)}`,
        });
      }
    }
  }
  return issues;
}
