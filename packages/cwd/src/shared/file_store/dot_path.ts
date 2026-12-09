import { isDeploymentSettingsPath } from '../deployment/deployment_settings.ts';
import { isSharedPath } from './shared_path.ts';

/**
 * Dot-prefixed path segments allowed in drafts and revisions: `.local`
 * directories and pack manifests (`PACK_MANIFEST_FILENAME` in
 * `@noemata/frames-store`).
 */
const SERVED_DOT_SEGMENTS = new Set(['.local', '.pack.json']);

/**
 * Whether `path` has a dot-prefixed segment other than those in
 * {@link SERVED_DOT_SEGMENTS}, ignoring case. Drafts, revisions, and working
 * directories do not serve tool config paths such as `.git`, `.claude`,
 * `.vscode`, and `.pi`. Shared state under `.shared` is served by file-store
 * areas. Revisions hold the deployment settings file.
 */
export function isUnservedDotPath(path: string): boolean {
  return (
    path
      .toLowerCase()
      .split('/')
      .some((segment) => segment.startsWith('.') && !SERVED_DOT_SEGMENTS.has(segment)) &&
    !isSharedPath(path) &&
    !isDeploymentSettingsPath(path)
  );
}
