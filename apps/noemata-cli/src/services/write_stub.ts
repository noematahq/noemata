import fsp from 'node:fs/promises';

/**
 * Write `content` to `file` only when it does not already exist. Used for the
 * per-service override stubs (`server.overrides.yml`, `config.d/zz-overrides.xml`,
 * `overrides/zz-overrides.yml`): generated once as an empty, discoverable starting
 * point, then never touched again so a user's edits are never clobbered.
 *
 * Uses the `wx` open flag for an atomic create-if-missing — no read-then-write
 * race.
 */
export async function writeStubIfAbsent(file: string, content: string): Promise<void> {
  try {
    await fsp.writeFile(file, content, { encoding: 'utf-8', flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
      return;
    }
    throw err;
  }
}
