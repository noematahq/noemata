import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Returns whether any existing path segment below `root` is a symbolic link.
 * The file layers reject paths through links because a link can name a file
 * outside `root`.
 */
export async function passesThroughSymbolicLink(root: string, fullPath: string): Promise<boolean> {
  const relative = path.relative(root, fullPath);
  if (relative === '') {
    return false;
  }
  const checks: Promise<boolean>[] = [];
  let prefix = root;
  for (const segment of relative.split(path.sep)) {
    prefix += path.sep + segment;
    checks.push(isSymbolicLink(prefix));
  }
  return (await Promise.all(checks)).includes(true);
}

async function isSymbolicLink(file: string): Promise<boolean> {
  try {
    return (await fs.lstat(file)).isSymbolicLink();
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
