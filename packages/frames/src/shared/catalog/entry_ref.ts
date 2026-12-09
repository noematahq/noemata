/**
 * Splits an entry ref, `<workspace path>#<name>`, at its last `#`. Returns
 * `null` when the ref has no `#`, an empty path, or an empty name.
 */
export function parseEntryRef(ref: string): { path: string; name: string } | null {
  const separator = ref.lastIndexOf('#');
  if (separator <= 0 || separator === ref.length - 1) {
    return null;
  }
  return { path: ref.slice(0, separator), name: ref.slice(separator + 1) };
}
