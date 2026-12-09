import fs from 'node:fs/promises';
import path from 'node:path';
import {
  areaForPath,
  assertFileStoreAreas,
  type FileStoreArea,
} from '../../shared/file_store/file_store_areas.ts';
import { patternEnumerationRoot } from '../../shared/file_system/path_pattern.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deletes `fs.local` files past their area's retention window and removes empty ancestor directories. */
export async function pruneExpiredAreaFiles(options: {
  /** The working tree root the area patterns resolve under. */
  root: string;
  areas: readonly FileStoreArea[];
  now?: number;
}): Promise<{ deleted: number }> {
  const now = options.now ?? Date.now();
  let deleted = 0;

  assertFileStoreAreas(options.areas);

  const areasByRoot = new Map<string, FileStoreArea[]>();
  for (const area of options.areas) {
    if (!('expire_after' in area.retention)) {
      continue;
    }
    const enumerationRoot = patternEnumerationRoot({ patterns: [area.pattern] });
    const grouped = areasByRoot.get(enumerationRoot) ?? [];
    grouped.push(area);
    areasByRoot.set(enumerationRoot, grouped);
  }

  for (const [enumerationRoot, groupedAreas] of areasByRoot) {
    const base = path.join(options.root, enumerationRoot);
    const entries = await fs
      .readdir(base, { recursive: true, withFileTypes: true })
      .catch((error: unknown) => {
        if (isErrnoCode(error, 'ENOENT')) {
          return [];
        }
        throw error;
      });

    const files: Array<{ fullPath: string; horizon: number; area: FileStoreArea }> = [];
    for (const entry of entries) {
      const fullPath = path.join(entry.parentPath, entry.name);
      if (entry.isFile()) {
        const relativePath = path.relative(options.root, fullPath).split(path.sep).join('/');
        const area = areaForPath(options.areas, relativePath);
        if (area && groupedAreas.includes(area) && 'expire_after' in area.retention) {
          files.push({
            fullPath,
            horizon: now - area.retention.expire_after.days * DAY_MS,
            area,
          });
        }
      }
    }
    // Only files that actually went count; an unlink that fails (EPERM,
    // EBUSY) is not freed space.
    const outcomes = await Promise.all(
      files.map(async ({ fullPath, horizon, area }) => {
        const stat = await fs.stat(fullPath).catch(() => null);
        if (!stat || stat.mtimeMs >= horizon) {
          return null;
        }
        return fs.unlink(fullPath).then(
          () => ({ fullPath, area }),
          () => null,
        );
      }),
    );
    const removed = outcomes.filter((outcome) => outcome !== null);
    deleted += removed.length;

    const directories = new Set<string>();
    for (const { fullPath, area } of removed) {
      let dir = path.dirname(fullPath);
      while (dir !== base && dir.startsWith(`${base}${path.sep}`)) {
        const relativeDir = path.relative(options.root, dir).split(path.sep).join('/');
        if (
          areaForPath(options.areas, relativeDir) !== area &&
          areaForPath(options.areas, `${relativeDir}/`) !== area
        ) {
          break;
        }
        directories.add(dir);
        dir = path.dirname(dir);
      }
    }
    // Deepest-first so an emptied matching tree collapses; non-empty removals no-op.
    for (const dir of [...directories].sort((a, b) => b.length - a.length)) {
      await fs.rmdir(dir).catch(() => {});
    }
  }

  return { deleted };
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: unknown }).code === code
  );
}
