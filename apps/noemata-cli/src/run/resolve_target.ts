import path from 'node:path';
import { isDocumentPath } from '@noemata/frames/shared/runner/resolve_run_target.ts';

/**
 * The workspace paths a frame/page **path** input could mean, or `null` when
 * the input isn't a path at all.
 *
 * A relative input has two natural roots — the project (so a workspace path
 * like `@frames/x.frame.json` works from anywhere with `--project`) and the
 * cwd — and both can land inside the project, so the caller disambiguates by
 * which one the tree actually has rather than by a fixed precedence. An
 * absolute input collapses to one candidate.
 */
export function toWorkspacePaths(input: string, projectDir: string, cwd: string): string[] | null {
  if (!isDocumentPath(input)) {
    return null;
  }
  const candidates = new Set<string>();
  for (const base of [projectDir, cwd]) {
    const relative = path.relative(projectDir, path.resolve(base, input));
    if (relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)) {
      candidates.add(relative.split(path.sep).join('/'));
    }
  }
  if (candidates.size === 0) {
    throw new Error(`"${input}" is outside the project at ${projectDir}.`);
  }
  return [...candidates];
}
