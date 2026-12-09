/** Returns whether all, some, or none of `paths` are selected, as a checkbox shows it. */
export function checkedStateOf(
  paths: readonly string[],
  selected: ReadonlySet<string>,
): boolean | 'indeterminate' {
  const count = paths.filter((path) => selected.has(path)).length;
  return count === 0 ? false : count === paths.length ? true : 'indeterminate';
}
