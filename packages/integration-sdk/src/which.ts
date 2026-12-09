import { access, constants, stat } from 'node:fs/promises';
import { delimiter, extname, isAbsolute, resolve, sep } from 'node:path';

const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD';

/**
 * Suffixes to try for `name`, in precedence order. Unix uses no suffixes.
 * Windows uses `PATHEXT` unless `name` already has one of those extensions.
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
    // `X_OK` also grants search permission on directories. Require a regular file.
    const info = await stat(path);
    if (!info.isFile()) {
      return false;
    }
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
 * Absolute path of an executable on `PATH`, or `undefined`. A `name` containing
 * a path separator is taken as a path and only checked for executability. Costs
 * no subprocess.
 */
export async function which(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> {
  const extensions = executableExtensions(env, name);

  if (name.includes('/') || name.includes(sep)) {
    const path = isAbsolute(name) ? name : resolve(name);
    const found = await Promise.all(
      extensions.map(async (extension) =>
        (await isExecutable(path + extension)) ? extension : null,
      ),
    );
    const extension = found.find((value) => value !== null);
    return extension === undefined ? undefined : path + extension;
  }

  const candidates = (env.PATH ?? '')
    .split(delimiter)
    .filter((dir) => dir !== '')
    .flatMap((dir) => extensions.map((extension) => resolve(dir, name + extension)));

  // Probe concurrently, then select the first match in `PATH` order.
  const executable = await Promise.all(candidates.map(isExecutable));
  const index = executable.indexOf(true);
  return index === -1 ? undefined : candidates[index];
}
