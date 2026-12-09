import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import { escapePointerSegment } from '@noemata/cwd/json';
import { AUTHORED_FILE_FIELDS } from '../document/authored_file_fields.ts';
import type { SourceDocument } from '../document/source_document.ts';
import {
  CONNECT_KEY,
  readUseRef,
  TEMPLATE_USE_KEYS,
  templateRefFile,
} from '../templates/walk_use_refs.ts';
import type { DocumentIssue } from './frame_store_errors.ts';
import { LocalDependencyError } from './local_dependency_errors.ts';
import { parseFrameId } from './frame_id.ts';
import { isLocalRoute } from './route_locality.ts';
import { matchRouteOrSection, type RouteTrie } from './route_trie.ts';
import { fileReferencesOf, routeReferencesOf } from './validate_links.ts';

/** The file part of a `<path>#<name>` reference, or `null` for a bare name. */
function referencedFile(input: unknown): string | null {
  const ref = readUseRef(input);
  return ref === undefined ? null : templateRefFile(ref);
}

/**
 * The authored keys whose input names another workspace file, each with
 * the file it names. Materialization has already resolved these to
 * `@frames/…` paths, so the check reads them as written.
 */
const FILE_REFERENCE_KEYS: Readonly<Record<string, (input: unknown) => string | null>> = {
  '@expr/secret': (input) => (typeof input === 'string' ? input : null),
  ...Object.fromEntries(TEMPLATE_USE_KEYS.map(({ key }) => [key, referencedFile])),
  [CONNECT_KEY]: referencedFile,
  ...AUTHORED_FILE_FIELDS,
};

/**
 * Returns validation issues for literal references from a shared document to
 * local files. Checks secret declarations, templates, connectors, table and
 * Markdown files, linked files, and embedded or linked routes against `trie`.
 * A shared file is published without its local dependencies. Local documents
 * may reference local and shared files.
 */
export function localReferenceIssues(
  document: Pick<SourceDocument<unknown>, 'path' | 'local' | 'getFragments'>,
  trie: RouteTrie,
): DocumentIssue[] {
  if (document.local) {
    return [];
  }
  const issues: DocumentIssue[] = [];
  const report = (target: string, pointer: string) =>
    issues.push({
      kind: 'local_dependency',
      message: LocalDependencyError.describe(target, document.path),
      pointer,
    });
  for (const [pointer, fragment] of document.getFragments()) {
    for (const [key, fileOf] of Object.entries(FILE_REFERENCE_KEYS)) {
      if (!(key in fragment)) {
        continue;
      }
      const file = fileOf((fragment as Record<string, unknown>)[key]);
      if (file !== null && isLocalPath(file)) {
        report(file, `${pointer}/${escapePointerSegment(key)}`);
      }
    }
  }
  for (const { pointer, path } of fileReferencesOf(document)) {
    if (isLocalPath(path)) {
      report(path, pointer);
    }
  }
  for (const { pointer, target } of routeReferencesOf(document)) {
    const id = 'route' in target ? target.route.id : target.frame.id;
    const match = matchRouteOrSection(trie, parseFrameId(id));
    if (match !== null && isLocalRoute(match)) {
      report(id, pointer);
    }
  }
  return issues;
}
