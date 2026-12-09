import { SHARED_NAMESPACE, type FileStoreNamespaceFilter } from '@noemata/cwd/file_store';
import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import { areaForPath } from '@noemata/cwd/file_store/areas';
import { compilePathPattern, splitPatternList } from '@noemata/cwd/file_system';
import type { QueryObject } from '@noemata/sql/query_fragment.ts';

/** The `area` value of a path that no declared area matches. */
const UNCLASSIFIED_AREA = '';

/** Redundant area hint for exact paths; namespace and version selection remain unchanged. */
export function fileStorePathAreas(
  areas: readonly FileStoreArea[],
  paths: readonly string[],
): QueryObject {
  return {
    sql: 'area IN ({path_areas:Array(String)})',
    parameters: {
      path_areas: [
        ...new Set(paths.map((path) => areaForPath(areas, path)?.id ?? UNCLASSIFIED_AREA)),
      ],
    },
  };
}

/**
 * Limits a query to unclassified rows when `namespace` leaves out the `shared`
 * namespace, because the store writes declared areas only to `shared`.
 * Returns `null` when `namespace` includes `shared` or matches every namespace.
 */
export function fileStoreNamespaceAreas(namespace: FileStoreNamespaceFilter): QueryObject | null {
  if (namespace === null || [namespace].flat().includes(SHARED_NAMESPACE)) {
    return null;
  }
  return {
    sql: 'area = {unclassified_area:String}',
    parameters: { unclassified_area: UNCLASSIFIED_AREA },
  };
}

/** Exclude only areas wholly covered by a negated literal subtree or the identical pattern. */
export function fileStoreExcludedAreas(
  areas: readonly FileStoreArea[],
  options: {
    patterns?: string[];
    exclude?: string[];
  },
): QueryObject | null {
  const { negated } = splitPatternList(options);
  const excluded = areas
    .filter((area) => negated.some((pattern) => containsPattern(pattern, area.pattern)))
    .map((area) => area.id);
  return excluded.length
    ? {
        sql: 'area NOT IN ({excluded_areas:Array(String)})',
        parameters: { excluded_areas: excluded },
      }
    : null;
}

function containsPattern(outer: string, inner: string): boolean {
  compilePathPattern(outer);
  compilePathPattern(inner);
  if (outer === inner) {
    return true;
  }
  const anywhere = outer.startsWith('**/');
  const subtree = anywhere ? outer.slice(3) : outer;
  if (!subtree.endsWith('/**')) {
    return false;
  }
  const literal = subtree.slice(0, -3);
  if (!literal || /[*?]/.test(literal)) {
    return false;
  }
  return (
    inner === literal ||
    inner.startsWith(`${literal}/`) ||
    (anywhere && inner.includes(`/${literal}/`))
  );
}
