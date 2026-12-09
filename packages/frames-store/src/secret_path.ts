import { resolveAuthoredPath, resolveWorkspacePath } from './resolve_workspace_path.ts';
import { SecretPathError } from './secret_path_error.ts';

/** Normalize a secret file path without allowing aliases outside @frames. */
export function normalizeSecretPath(path: string): string {
  if (
    !path.startsWith('@frames/') ||
    /[\\?#%]/.test(path) ||
    [...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  ) {
    throw new SecretPathError(path);
  }
  let normalized: string;
  try {
    normalized = resolveWorkspacePath(path.slice('@frames/'.length), '@frames');
  } catch (cause) {
    throw new SecretPathError(path, { cause });
  }
  if (!normalized.endsWith('.secret.json') || normalized === '@frames/.secret.json') {
    throw new SecretPathError(path);
  }
  return normalized;
}

/** Resolve a literal secret reference against its authoring document. */
export function resolveSecretPath(path: string, documentPath: string): string {
  try {
    return normalizeSecretPath(resolveAuthoredPath(path, documentPath));
  } catch (cause) {
    throw new SecretPathError(path, { cause });
  }
}
