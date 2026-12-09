import { createServer } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { InspectorBusyError, SpawnFailedError } from '../errors.ts';
import { tryConnectCdp } from './cdp_client.ts';
import { spawnInspectable, type SpawnedInspectable } from './spawn_inspectable.ts';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

const handles: SpawnedInspectable[] = [];

afterEach(async () => {
  for (const h of handles.splice(0)) {
    if (h.child.exitCode === null && !h.child.killed) {
      try {
        h.child.kill('SIGKILL');
      } catch {
        // already gone
      }
    }
    await h.exited.catch(() => undefined);
  }
});

function trackedSpawn(args: Parameters<typeof spawnInspectable>[0]): SpawnedInspectable {
  const h = spawnInspectable(args);
  handles.push(h);
  return h;
}

describe('spawnInspectable', () => {
  it('resolves inspectorReady with the child pid when --inspect-wait opens', async () => {
    const inspectorPort = await freePort();
    const spawned = trackedSpawn({
      command: ['node', '-e', 'setTimeout(() => {}, 30000)'],
      inspectorPort,
      inheritStdio: false,
    });

    const pid = await spawned.inspectorReady;
    expect(pid).toBe(spawned.child.pid);
  });

  it('rejects inspectorReady when the child exits before the inspector opens', async () => {
    // A non-Node command exits 0 without ever printing "Debugger listening".
    // Before the fix this caused `await spawned.inspectorReady` to hang.
    const inspectorPort = await freePort();
    const spawned = trackedSpawn({
      command: ['true'],
      inspectorPort,
      inheritStdio: false,
    });

    await expect(spawned.inspectorReady).rejects.toBeInstanceOf(SpawnFailedError);
  });

  it('rejects inspectorReady with InspectorBusyError when the port is already taken', async () => {
    // Hold the inspector port with our own listener so Node prints
    // "address already in use" on stderr.
    const inspectorPort = await freePort();
    const blocker = createServer();
    blocker.unref();
    await new Promise<void>((resolve) => blocker.listen(inspectorPort, '127.0.0.1', resolve));

    try {
      const spawned = trackedSpawn({
        command: ['node', '-e', 'setTimeout(() => {}, 5000)'],
        inspectorPort,
        inheritStdio: false,
      });
      await expect(spawned.inspectorReady).rejects.toBeInstanceOf(InspectorBusyError);
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  });

  it('preserves the caller-supplied env.NODE_OPTIONS when adding --inspect-wait', async () => {
    const inspectorPort = await freePort();
    // The child writes its own NODE_OPTIONS to stdout. With --inspect-wait
    // the script is paused before any JS runs, so we connect via CDP and
    // call runIfWaitingForDebugger to release it.
    const spawned = trackedSpawn({
      command: ['node', '-e', 'console.log(process.env.NODE_OPTIONS); process.exit(0);'],
      env: { NODE_OPTIONS: '--enable-source-maps' },
      inspectorPort,
      inheritStdio: false,
    });
    await spawned.inspectorReady;

    const stdout = spawned.child.stdout;
    if (!stdout) {
      throw new Error('child stdout not captured');
    }
    const linePromise = new Promise<string>((resolve) => {
      stdout.once('data', (chunk: Buffer) => resolve(chunk.toString('utf-8').trim()));
    });

    const client = await tryConnectCdp({ port: inspectorPort });
    if (!client) {
      throw new Error('failed to connect to inspector');
    }
    try {
      await client.Runtime.runIfWaitingForDebugger();
      const line = await linePromise;
      expect(line).toContain('--enable-source-maps');
      expect(line).toContain('--inspect-wait');
    } finally {
      await client.close().catch(() => undefined);
    }
  });
});
