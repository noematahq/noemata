import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveProjectPorts } from './resolve_project_ports.ts';

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

it('keeps defaults and literals fixed and only offsets worktree ports', async () => {
  const probe = vi.fn(async () => true);
  const ports = await resolveProjectPorts(
    [
      { path: 'default', value: undefined, base: 3210, active: true },
      { path: 'literal', value: 4000, base: 3210, active: true },
      { path: 'worktree', value: 'worktree', base: 3210, active: true },
    ],
    7,
    probe,
    lifetime.signal,
  );
  expect(Object.fromEntries(ports)).toEqual({ default: 3210, literal: 4000, worktree: 3217 });
  expect(probe).not.toHaveBeenCalled();
});

it('chooses the first available ports and excludes fixed and earlier automatic selections', async () => {
  const probe = vi.fn(async (port: number) => port !== 3210);
  const ports = await resolveProjectPorts(
    [
      { path: 'one', value: 'auto', base: 3210, active: true },
      { path: 'two', value: 'auto', base: 3210, active: true },
      { path: 'fixed', value: 3211, base: 3210, active: true },
    ],
    7,
    probe,
    lifetime.signal,
  );
  expect(Object.fromEntries(ports)).toEqual({ fixed: 3211, one: 3212, two: 3213 });
  expect(probe.mock.calls.map(([port]) => port)).toEqual([3210, 3212, 3210, 3213]);
});

it('does not probe inactive ports', async () => {
  const probe = vi.fn(async () => false);
  expect(
    Object.fromEntries(
      await resolveProjectPorts(
        [{ path: 'keeper', value: 'auto', base: 9181, active: false }],
        7,
        probe,
        lifetime.signal,
      ),
    ),
  ).toEqual({ keeper: 9181 });
  expect(probe).not.toHaveBeenCalled();
});

it('rejects duplicate fixed ports and exhausts the bounded search', async () => {
  await expect(
    resolveProjectPorts(
      [
        { path: 'one', value: 3210, base: 3210, active: true },
        { path: 'two', value: 3210, base: 3210, active: true },
      ],
      0,
      async () => true,
      lifetime.signal,
    ),
  ).rejects.toThrow('also assigned');
  await expect(
    resolveProjectPorts(
      [{ path: 'auto', value: 'auto', base: 65535, active: true }],
      0,
      async () => false,
      lifetime.signal,
    ),
  ).rejects.toThrow('No available port');
});

it('stops automatic selection when its lifetime ends', async () => {
  const probe = vi.fn(async () => {
    lifetime.abort();
    return true;
  });
  await expect(
    resolveProjectPorts(
      [{ path: 'auto', value: 'auto', base: 3210, active: true }],
      0,
      probe,
      lifetime.signal,
    ),
  ).rejects.toBe(lifetime.signal.reason);
  expect(probe).toHaveBeenCalledOnce();
});

it('treats explicit default like an unset port without probing', async () => {
  const probe = vi.fn(async () => false);
  const ports = await resolveProjectPorts(
    [
      { path: 'http', value: 'default', base: 8123, active: true },
      { path: 'grpc', value: 'default', base: 4317, active: true },
    ],
    13,
    probe,
    lifetime.signal,
  );
  expect(Object.fromEntries(ports)).toEqual({ http: 8123, grpc: 4317 });
  expect(probe).not.toHaveBeenCalled();
});
