import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { openInViewer } from './open.ts';

const { spawn, unref } = vi.hoisted(() => {
  vi.resetModules();
  return { spawn: vi.fn(), unref: vi.fn() };
});
vi.mock('node:child_process', () => ({ spawn }));

afterAll(() => {
  vi.doUnmock('node:child_process');
  vi.resetModules();
});

beforeEach(() => {
  vi.clearAllMocks();
  spawn.mockReturnValue({ unref });
});

it('launches the installed Speedscope CLI through Node without downloading a package', () => {
  openInViewer('/tmp/profile.cpuprofile', 'speedscope');
  expect(spawn.mock.calls).toEqual([
    [
      process.execPath,
      [fileURLToPath(import.meta.resolve('speedscope/bin/cli.mjs')), '/tmp/profile.cpuprofile'],
      { stdio: 'ignore', detached: true },
    ],
  ]);
  expect(unref).toHaveBeenCalledOnce();
});

it('does not launch a process when the viewer is disabled', () => {
  openInViewer('/tmp/profile.cpuprofile', 'none');
  expect(spawn).not.toHaveBeenCalled();
});
