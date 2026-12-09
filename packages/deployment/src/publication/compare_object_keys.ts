import type { KeyedObject, KeyedObjectListing } from '@noemata/frames/shared/catalog/object_key.ts';
import { stringify } from '@noemata/std/stringify.ts';
import type { PreviewObjectChangeDTO } from '@noemata/specs/api/deployment/deployment_specs.ts';

/**
 * Returns the objects added, deleted, or modified between `served` and
 * `proposed`, sorted by ref. An object is modified when its keys differ, and
 * a modified object carries both materialized definitions.
 * Objects in a file that failed to resolve in either revision are left out.
 * `changedBy` returns the changed files that affect each object's declaring file.
 */
export function compareObjectKeys(
  served: KeyedObjectListing,
  proposed: KeyedObjectListing,
  changedBy: (path: string) => string[],
): PreviewObjectChangeDTO[] {
  const unresolved = (path: string) => served.errors.has(path) || proposed.errors.has(path);
  const before = new Map(
    served.entries.filter(({ path }) => !unresolved(path)).map((entry) => [entry.ref, entry]),
  );
  const after = new Map(
    proposed.entries.filter(({ path }) => !unresolved(path)).map((entry) => [entry.ref, entry]),
  );
  const changes: PreviewObjectChangeDTO[] = [];
  for (const [ref, entry] of after) {
    const previous = before.get(ref);
    if (previous === undefined) {
      changes.push({
        ...identity(entry),
        kind: 'added',
        served_key: null,
        proposed_key: entry.key,
        definitions: null,
      });
    } else if (previous.key !== entry.key) {
      changes.push({
        ...identity(entry),
        kind: 'modified',
        served_key: previous.key,
        proposed_key: entry.key,
        definitions: { served: formatted(previous), proposed: formatted(entry) },
      });
    }
  }
  for (const [ref, entry] of before) {
    if (!after.has(ref)) {
      changes.push({
        ...identity(entry),
        kind: 'deleted',
        served_key: entry.key,
        proposed_key: null,
        definitions: null,
      });
    }
  }
  return changes.sort((a, b) => a.ref.localeCompare(b.ref));

  function identity({ ref, path, name }: { ref: string; path: string; name: string }) {
    return { ref, path, name, changed_by: changedBy(path) };
  }
}

/** The object's definition as JSON with sorted keys and two-space indentation. */
function formatted(object: KeyedObject): string {
  return JSON.stringify(JSON.parse(stringify(object.definition())), null, 2);
}
