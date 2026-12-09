import { FRAMES_DIR, pathToBaseDir } from './get_frame_paths.ts';
import { WorkspacePathError } from './resolve_workspace_path_errors.ts';

/** Whether `path` names a workspace location on its own, e.g. `@frames/dash/data.arrow`. */
export function isWorkspaceAbsolutePath(path: string): boolean {
  return path.startsWith('@');
}

/** Resolve a workspace path against a workspace directory. */
export function resolveWorkspacePath(path: string, baseDir: string): string {
  if (isWorkspaceAbsolutePath(path)) {
    return path;
  }
  if (path.startsWith('/')) {
    throw new WorkspacePathError(path, 'must be relative');
  }

  const parts = baseDir.split('/').filter((part) => part.length > 0);
  for (const part of path.split('/')) {
    if (part === '' || part === '.') {
      continue;
    }
    if (part === '..') {
      if (parts.length <= 1) {
        throw new WorkspacePathError(path, 'escapes the workspace');
      }
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

/**
 * Resolve a path authored in the document at `documentPath`. A path that starts
 * with `@` is a workspace path; any other path resolves against the document's
 * directory. Throws when the path starts with `/`, leaves the workspace, or
 * resolves against a document outside `@frames/`.
 */
export function resolveAuthoredPath(path: string, documentPath: string): string {
  if (isWorkspaceAbsolutePath(path)) {
    return path;
  }
  return resolveWorkspacePath(path, `${FRAMES_DIR}/${pathToBaseDir(documentPath)}`);
}

/** Returns whether `id` starts with `./` or `../`. */
export function isRelativeId(id: string): boolean {
  return id.startsWith('./') || id.startsWith('../');
}

/**
 * Resolves a relative route or frame document id against the directory of the
 * document at `documentPath`. For example, `./views/containers` in
 * `@frames/docker/index.frame.json` resolves to `docker/views/containers`, and
 * `../` resolves to `''`, the root frame. `{Name}` segments are kept. Returns
 * `null` when the id leaves `@frames/`.
 */
export function resolveIdInDirectory(id: string, documentPath: string): string | null {
  const segments = pathToBaseDir(documentPath)
    .split('/')
    .filter((segment) => segment.length > 0);
  for (const segment of id.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment !== '..') {
      segments.push(segment);
    } else if (segments.pop() === undefined) {
      return null;
    }
  }
  return segments.join('/');
}
