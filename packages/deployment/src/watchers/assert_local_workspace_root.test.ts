import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertLocalWorkspaceRoot } from './assert_local_workspace_root.ts';
import { LocalWorkspaceRootUnavailableError } from './local_workspace_root_errors.ts';

describe('assertLocalWorkspaceRoot', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'assert-workspace-root-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('accepts an existing directory', () => {
    expect(() => assertLocalWorkspaceRoot('local', root)).not.toThrow();
  });

  it('names the configured mode when the root is missing', () => {
    const missing = join(root, 'nope');

    expect(() => assertLocalWorkspaceRoot('remote', missing)).toThrow(
      LocalWorkspaceRootUnavailableError,
    );
    expect(() => assertLocalWorkspaceRoot('remote', missing)).toThrow(
      /^fs\.remote cannot serve the project directory .*, because it is not an accessible directory/,
    );
    expect(() => assertLocalWorkspaceRoot('local', missing)).toThrow(
      /^fs\.local cannot serve the project directory .*, because it is not an accessible directory/,
    );
  });

  it('rejects a path that is not a directory', async () => {
    const file = join(root, 'a-file');
    await writeFile(file, 'x');

    expect(() => assertLocalWorkspaceRoot('remote', file)).toThrow(
      LocalWorkspaceRootUnavailableError,
    );
  });

  it('carries the mode and root on the error', () => {
    try {
      assertLocalWorkspaceRoot('remote', join(root, 'nope'));
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(LocalWorkspaceRootUnavailableError.is(error)).toBe(true);
      expect((error as LocalWorkspaceRootUnavailableError).mode).toBe('remote');
      expect((error as LocalWorkspaceRootUnavailableError).root).toBe(join(root, 'nope'));
    }
  });
});
