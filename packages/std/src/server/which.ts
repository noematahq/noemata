import { access, constants, stat } from 'node:fs/promises';
import { delimiter, extname, isAbsolute, resolve, sep } from 'node:path';

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/**
 * Suffixes to try for `name`, in precedence order. Unix has none — the
 * executable bit is the whole test. Windows decides by extension, so `PATHEXT`
 * is appended, except when `name` already ends in one of those extensions, which
 * is then used verbatim rather than growing a second suffix.
 */
function executableExtensions(env: NodeJS.ProcessEnv, name: string): string[] {
  if (process.platform !== 'win32') {
    return [''];
  }
  const pathext = (env.PATHEXT ?? DEFAULT_PATHEXT).split(delimiter).filter((ext) => ext !== '');
  const extension = extname(name);
  const alreadyExecutable = pathext.some(
    (candidate) => candidate.toLowerCase() === extension.toLowerCase(),
  );
  return alreadyExecutable ? [''] : pathext;
}

async function isExecutable(path: string): Promise<boolean> {
  try {
    // Must be a regular file: `X_OK` is *search* permission on a directory, so
    // testing access alone reports any directory on `PATH` whose name matches
    // the binary — which `which` would not. `stat` follows symlinks, so a
    // symlinked executable still counts.
    const info = await stat(path);
    if (!info.isFile()) {
      return false;
    }
    // `X_OK` is not meaningful on Windows (it reports every readable file as
    // executable); there the extension is what decides, and the candidate has
    // already been filtered by `PATHEXT`.
    if (process.platform === 'win32') {
      return true;
    }
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve an executable's absolute path the way a shell would: the first entry
 * on `PATH` that holds an executable file of that name, or `null` when there is
 * none. A `name` that already contains a path separator is taken as a path and
 * only checked for executability.
 *
 * Prefer this over spawning `which`/`where`: it costs no subprocess, behaves the
 * same on Windows, and is safe to call on a request path.
 */
export async function whichBinary(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const extensions = executableExtensions(env, name);

  if (name.includes('/') || name.includes(sep)) {
    const path = isAbsolute(name) ? name : resolve(name);
    const found = await Promise.all(
      extensions.map(async (extension) =>
        (await isExecutable(path + extension)) ? extension : null,
      ),
    );
    const extension = found.find((value) => value !== null);
    return extension === undefined ? null : path + extension;
  }

  const candidates = (env.PATH ?? '')
    .split(delimiter)
    .filter((dir) => dir !== '')
    .flatMap((dir) => extensions.map((extension) => resolve(dir, name + extension)));

  // Probed concurrently but resolved in `PATH` order, so the answer matches
  // what the shell would pick.
  const executable = await Promise.all(candidates.map(isExecutable));
  const index = executable.indexOf(true);
  return index === -1 ? null : candidates[index];
}
