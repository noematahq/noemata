import fsp from 'node:fs/promises';
import os from 'node:os';

/** Replace a leading `~/` with the user's home directory. */
export function expandHome(p: string): string {
  if (p.startsWith('~/')) {
    return `${os.homedir()}/${p.slice(2)}`;
  }
  return p;
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fsp.access(expandHome(p));
    return true;
  } catch {
    return false;
  }
}
