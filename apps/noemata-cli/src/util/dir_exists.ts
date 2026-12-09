import fsp from 'node:fs/promises';

/** Whether `absPath` exists and is a directory. */
export async function dirExists(absPath: string): Promise<boolean> {
  try {
    return (await fsp.stat(absPath)).isDirectory();
  } catch {
    return false;
  }
}
