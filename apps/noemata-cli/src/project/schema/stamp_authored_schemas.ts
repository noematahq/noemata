import fsp from 'node:fs/promises';
import path from 'node:path';
import { schemaKeyRef, withSchemaKey } from '@noemata/deployment/publication/schema_key.ts';
import {
  FILE_KIND_OVERLAY_PATTERNS,
  FILE_KIND_PATTERNS,
} from '@noemata/frames-store/file_kinds.ts';
import { toPosix } from '../../init/pack_io.ts';
import type { ProjectPaths } from '../project_paths.ts';

/**
 * Add a `$schema` key to every authored file under `@frames/` that has none, so
 * editors validate it against the schema in `.data/schemas/`. Covers the base
 * and overlay files of each kind that stamps a schema. The key is inserted as the
 * first property and the rest of the file keeps its formatting. Files that already
 * have `$schema`, files whose root is not a JSON object, and files under
 * `node_modules` are left unchanged.
 *
 * Returns the workspace paths of the files it changed, sorted.
 */
export async function stampAuthoredSchemas(paths: ProjectPaths): Promise<string[]> {
  const candidates = await Array.fromAsync(
    fsp.glob([...FILE_KIND_PATTERNS, ...FILE_KIND_OVERLAY_PATTERNS], {
      cwd: paths.root,
      exclude: (name) => path.basename(name) === 'node_modules',
    }),
  );
  const stamped = await Promise.all(
    candidates.map(async (relPath) => {
      const workspacePath = toPosix(relPath);
      const ref = schemaKeyRef(workspacePath);
      if (ref === null) {
        return null;
      }
      const file = path.join(paths.root, relPath);
      const text = await fsp.readFile(file, 'utf-8');
      const next = withSchemaKey(text, ref);
      if (next === null) {
        return null;
      }
      await fsp.writeFile(file, next);
      return workspacePath;
    }),
  );
  return stamped.filter((workspacePath) => workspacePath !== null).sort();
}
