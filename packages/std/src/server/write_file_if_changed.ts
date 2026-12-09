import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * The permission bits of `stat.mode`, without the file-type bits.
 *
 * The replacement takes its permissions from a `chmod` instead of from `open`'s
 * mode argument, which the process umask masks: under `umask 077` a 0644 file
 * would come back 0600.
 */
const PERMISSION_BITS = 0o7777;

/**
 * Write a UTF-8 file without changing its mtime when its bytes already match.
 * Changed content replaces the directory entry so an existing hardlink keeps
 * its original inode and bytes.
 */
export async function writeFileIfChanged(filePath: string, content: string): Promise<boolean> {
  const current = await fsp.readFile(filePath, 'utf8').catch((error: unknown) => {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  });
  if (current === content) {
    return false;
  }
  const mode = await fsp.stat(filePath).then(
    (stat) => stat.mode & PERMISSION_BITS,
    (error: unknown) => {
      if (isNotFoundError(error)) {
        return undefined;
      }
      throw error;
    },
  );
  const temporaryPath = replacementPath(filePath);
  try {
    await fsp.writeFile(temporaryPath, content, { encoding: 'utf8', flag: 'wx' });
    if (mode !== undefined) {
      await fsp.chmod(temporaryPath, mode);
    }
    await fsp.rename(temporaryPath, filePath);
  } finally {
    await fsp.rm(temporaryPath, { force: true });
  }
  return true;
}

function replacementPath(filePath: string): string {
  return path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`,
  );
}

function isNotFoundError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
