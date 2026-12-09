import fsp from 'node:fs/promises';

/**
 * Per-project record of the *concrete* installed version of each
 * managed service binary. Lives at `<projectDir>/noemata.lock.json`
 * and is meant to be committed to git alongside `noemata.json`.
 *
 * Lock keys are service-binary identifiers, not Noemata's
 * `ServiceKind`, since the binary version is what we actually have to
 * resolve (`noemata` runs from source and has no binary entry).
 */
type LockKey = 'clickhouse' | 'otelcol-contrib';

export type VersionsLock = Partial<Record<LockKey, string>>;

export async function readVersionsLock(filePath: string): Promise<VersionsLock> {
  try {
    const content = await fsp.readFile(filePath, 'utf-8');
    return JSON.parse(content) as VersionsLock;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw err;
  }
}

export async function updateVersionsLock(filePath: string, entries: VersionsLock): Promise<void> {
  const existing = await readVersionsLock(filePath);
  const next = { ...existing, ...entries };
  await fsp.writeFile(filePath, JSON.stringify(sortKeys(next), null, 2) + '\n', 'utf-8');
}

/**
 * Whether {@link locked} satisfies a {@link requested} version constraint.
 *
 * - `requested === 'latest'` is satisfied by any concrete version.
 * - Otherwise we accept exact match or prefix-with-dot
 *   (`26.4` matches `26.4.3.29` but not `26.40.0.0`).
 */
export function satisfies(requested: string, locked: string | undefined): boolean {
  if (!locked) {
    return false;
  }
  if (requested === 'latest') {
    return true;
  }
  if (locked === requested) {
    return true;
  }
  return locked.startsWith(`${requested}.`);
}

function sortKeys<T extends Record<string, unknown>>(obj: T): T {
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = obj[key];
  }
  return sorted as T;
}
