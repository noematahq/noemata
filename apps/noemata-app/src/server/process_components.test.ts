import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startProcessComponents } from './process_components.ts';
import { SchedulerUnavailableError } from './process_component_errors.ts';

describe('process components', () => {
  let lifetime: AbortController;
  beforeEach(() => {
    lifetime = new AbortController();
  });
  afterEach(() => {
    lifetime.abort();
  });
  it.each([
    { apiEnabled: true, schedulerEnabled: false, expected: ['api:start', 'api:stop'] },
    { apiEnabled: false, schedulerEnabled: true, expected: ['scheduler:start', 'scheduler:stop'] },
    {
      apiEnabled: true,
      schedulerEnabled: true,
      expected: ['api:start', 'scheduler:start', 'scheduler:stop', 'api:stop'],
    },
    { apiEnabled: false, schedulerEnabled: false, expected: [] },
  ])(
    'starts only enabled components: API $apiEnabled, scheduler $schedulerEnabled',
    async ({ apiEnabled, schedulerEnabled, expected }) => {
      const events: string[] = [];
      const components = await startProcessComponents({
        signal: lifetime.signal,
        apiEnabled,
        schedulerEnabled,
        startAPI: async () => {
          events.push('api:start');
          return {
            dispose: async () => {
              events.push('api:stop');
            },
          };
        },
        startScheduler: async () => {
          events.push('scheduler:start');
          return {
            dispose: async () => {
              events.push('scheduler:stop');
            },
          };
        },
      });
      await Promise.all([components.dispose(lifetime.signal), components.dispose(lifetime.signal)]);
      expect(events).toEqual(expected);
    },
  );

  it('closes an API that started before scheduler startup failed', async () => {
    const events: string[] = [];
    const error = new Error('scheduler failed');
    await expect(
      startProcessComponents({
        signal: lifetime.signal,
        apiEnabled: true,
        schedulerEnabled: true,
        startAPI: async () => ({
          dispose: async () => {
            events.push('api:stop');
          },
        }),
        startScheduler: async () => {
          throw error;
        },
      }),
    ).rejects.toBe(error);
    expect(events).toEqual(['api:stop']);
  });

  it('stops all components when one shutdown fails', async () => {
    const events: string[] = [];
    const error = new Error('scheduler shutdown failed');
    const components = await startProcessComponents({
      signal: lifetime.signal,
      apiEnabled: true,
      schedulerEnabled: true,
      startAPI: async () => ({
        dispose: async () => {
          events.push('api:stop');
        },
      }),
      startScheduler: async () => ({
        dispose: async () => {
          events.push('scheduler:stop');
          throw error;
        },
      }),
    });
    await expect(components.dispose(lifetime.signal)).rejects.toMatchObject({ errors: [error] });
    expect(events).toEqual(['scheduler:stop', 'api:stop']);
  });

  it('starts the API when the scheduler cannot run', async () => {
    const events: string[] = [];
    const components = await startProcessComponents({
      signal: lifetime.signal,
      apiEnabled: true,
      schedulerEnabled: true,
      startAPI: async () => ({
        dispose: async () => {
          events.push('api:stop');
        },
      }),
      startScheduler: async () => null,
    });
    await components.dispose(lifetime.signal);
    expect(events).toEqual(['api:stop']);
  });

  it('rejects when the scheduler is the only enabled component and cannot start', async () => {
    await expect(
      startProcessComponents({
        signal: lifetime.signal,
        apiEnabled: false,
        schedulerEnabled: true,
        startAPI: async () => ({ dispose: async () => {} }),
        startScheduler: async () => null,
      }),
    ).rejects.toSatisfy(SchedulerUnavailableError.is);
  });

  it('closes a component that finishes starting after shutdown and skips the next component', async () => {
    const events: string[] = [];
    await expect(
      startProcessComponents({
        signal: lifetime.signal,
        apiEnabled: true,
        schedulerEnabled: true,
        startAPI: async () => {
          lifetime.abort();
          return {
            dispose: async () => {
              events.push('api:stop');
            },
          };
        },
        startScheduler: async () => {
          events.push('scheduler:start');
          return null;
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(events).toEqual(['api:stop']);
  });

  describe('process lifetime', () => {
    let child: ChildProcess;
    const start = async (mode: string): Promise<void> => {
      child = fork(new URL('./testing/scheduler_only_process.ts', import.meta.url), [mode], {
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      await once(child, 'message');
    };
    afterEach(() => {
      child.kill('SIGKILL');
    });

    it('keeps a scheduler-only process running until disposal', async () => {
      await start('scheduler');
      const exited = once(child, 'exit');
      await expect(Promise.race([exited, delay(500, 'running')])).resolves.toBe('running');
      child.send('stop');
      await expect(exited).resolves.toEqual([0, null]);
    });

    it('allows a process without an enabled component to exit', async () => {
      await start('no-scheduler');
      await expect(once(child, 'exit')).resolves.toEqual([0, null]);
    });
  });
});
