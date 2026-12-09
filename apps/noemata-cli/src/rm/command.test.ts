import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { Mock } from 'vitest';

vi.mock('@noemata/app-bootstrap/run.ts', () => ({
  run: vi.fn(),
}));

vi.mock('../project/resolve_project.ts', () => ({
  resolveProject: vi.fn(),
}));

import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { run } from '@noemata/app-bootstrap/run.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { runRm } from './command.ts';

describe('runRm — project resolution', () => {
  const originalIsTTY = process.stdin.isTTY;

  function mockArgs(values: { force?: boolean; project?: string } = {}) {
    (run as Mock).mockImplementation(async (cb) => {
      await cb({
        args: { values, positionals: [] },
        logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });
    });
  }

  function setTTY(value: boolean) {
    Object.defineProperty(process.stdin, 'isTTY', { value, configurable: true });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // Simulate a real terminal so the only thing forcing non-interactive
    // resolution is `--force`, not the absence of a TTY.
    setTTY(true);
    // No project anywhere: resolveProject signals it the clean way.
    (resolveProject as Mock).mockRejectedValue(new GracefulExitError(1));
  });

  afterEach(() => {
    Object.defineProperty(process.stdin, 'isTTY', { value: originalIsTTY, configurable: true });
  });

  it('resolves non-interactively under --force, so a missing project fails without prompting', async () => {
    mockArgs({ force: true });

    await expect(runRm()).rejects.toBeInstanceOf(GracefulExitError);
    expect(resolveProject).toHaveBeenCalledWith(expect.objectContaining({ interactive: false }));
  });

  it('passes a non-existent --project straight through under --force (clean failure)', async () => {
    mockArgs({ force: true, project: '/no/such/project' });

    await expect(runRm()).rejects.toBeInstanceOf(GracefulExitError);
    expect(resolveProject).toHaveBeenCalledWith(
      expect.objectContaining({ interactive: false, projectDir: '/no/such/project' }),
    );
  });

  it('also resolves non-interactively without --force, failing on a missing project', async () => {
    mockArgs({ force: false });

    await expect(runRm()).rejects.toBeInstanceOf(GracefulExitError);
    expect(resolveProject).toHaveBeenCalledWith(expect.objectContaining({ interactive: false }));
  });
});
