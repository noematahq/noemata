/** Splits a workspace path into its directory and file name. */
export function splitPath(path: string): { directory: string; name: string } {
  const separator = path.lastIndexOf('/');
  if (separator === -1) {
    return { directory: '', name: path };
  }
  return { directory: path.slice(0, separator), name: path.slice(separator + 1) };
}
