import { escapePointerSegment } from '@noemata/cwd/json';

/**
 * An overlay entry that sets only `enabled` for a name its base does not define.
 * The merge skips the entry. It can remain after a pack upgrade removes or
 * renames a name that the overlay enabled or disabled.
 */
export interface StaleOverrideEntry {
  overlayPath: string;
  /** JSON pointer of the entry in the overlay, such as `/workflows/nightly`. */
  pointer: string;
}

/** Whether `patch` sets only `enabled` for a name missing from `base`. */
export function isStaleOverrideEntry(
  base: Readonly<Record<string, unknown>> | undefined,
  name: string,
  patch: object,
): boolean {
  return (
    (base === undefined || !Object.hasOwn(base, name)) &&
    Object.keys(patch).every((field) => field === 'enabled')
  );
}

/** Returns stale entries from `override` at `/<key>` in `overlayPath`. */
export function staleOverrideEntries(
  key: string,
  base: Readonly<Record<string, unknown>> | undefined,
  override: Readonly<Record<string, object>> | undefined,
  overlayPath: string,
): StaleOverrideEntry[] {
  return Object.entries(override ?? {}).flatMap(([name, patch]) =>
    isStaleOverrideEntry(base, name, patch)
      ? [{ overlayPath, pointer: `/${key}/${escapePointerSegment(name)}` }]
      : [],
  );
}
