import fsp from 'node:fs/promises';
import path from 'node:path';

export async function findAncestor(startDir: string, marker: string): Promise<string | null> {
  let dir = path.resolve(startDir);

  for (;;) {
    try {
      await fsp.access(path.join(dir, marker));
      return dir;
    } catch {
      // not found
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}
