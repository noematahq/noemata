import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll } from 'vitest';

/** Package globs used by fixture workspaces. */
export const FIXTURE_PACKAGE_GLOBS = ['packages/*', 'apps/*'];

/**
 * Creates a temporary workspace from `files`, keyed by workspace-relative
 * path. Returns a function that provides the workspace directory.
 */
export function useFixtureWorkspace(files: Record<string, string>): () => string {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), 'noemata-changed-files-'));
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });
  return () => root;
}
