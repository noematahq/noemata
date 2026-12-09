import fsp from 'node:fs/promises';
import path from 'node:path';
import { NOEMATA_BIN_DIR } from './bin_dir.ts';

/**
 * Resolve {@link binary} against `~/.noemata/bin/` first (so an
 * `install`-ed binary wins over a system one) then `$PATH`. Returns
 * absolute path or `null`.
 */
export async function findBinary(binary: string): Promise<string | null> {
  if (binary.includes(path.sep)) {
    return (await isExecutable(binary)) ? binary : null;
  }

  const dirs = [NOEMATA_BIN_DIR, ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean)];

  for (const dir of dirs) {
    const candidate = path.join(dir, binary);
    if (await isExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    const stat = await fsp.stat(filePath);
    return stat.isFile() && (stat.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}
