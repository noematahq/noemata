import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { closeRemoteInspector, readTargetPid, tryConnectCdp } from './cdp_client.ts';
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

async function startTarget(): Promise<{ pid: number; port: number; handle: SpawnedInspectable }> {
  const port = await freePort();
  const handle = spawnInspectable({
    command: ['node', '-e', 'setTimeout(() => {}, 30000)'],
    inspectorPort: port,
    inheritStdio: false,
  });
  handles.push(handle);
  const pid = await handle.inspectorReady;
  return { pid, port, handle };
}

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

describe('cdp_client', () => {
  describe('tryConnectCdp', () => {
    it('returns undefined when nothing is listening on the port', async () => {
      const port = await freePort();
      const client = await tryConnectCdp({ port });
      expect(client).toBeUndefined();
    });

    it('returns a CDP client when an inspector is listening', async () => {
      const { port, handle } = await startTarget();
      const client = await tryConnectCdp({ port });
      try {
        expect(client).toBeDefined();
      } finally {
        await client?.close().catch(() => undefined);
      }
      expect(handle.child.exitCode).toBeNull();
    });

    it('returns undefined immediately when the signal is already aborted', async () => {
      const controller = new AbortController();
      controller.abort();
      const client = await tryConnectCdp({ port: 65500, signal: controller.signal });
      expect(client).toBeUndefined();
    });
  });

  describe('readTargetPid', () => {
    it('returns the pid of the process the inspector belongs to', async () => {
      const { pid, port } = await startTarget();
      const client = await tryConnectCdp({ port });
      try {
        // Profile mode requires running the script first; --inspect-wait
        // leaves the child paused. Resume so Runtime.evaluate can run.
        await client!.Runtime.runIfWaitingForDebugger();
        const reported = await readTargetPid(client!, AbortSignal.timeout(5_000));
        expect(reported).toBe(pid);
      } finally {
        await client?.close().catch(() => undefined);
      }
    });
  });

  describe('closeRemoteInspector', () => {
    it('actually frees the listening port (process._debugEnd)', async () => {
      const { port } = await startTarget();

      // Confirm something is listening before we close.
      const probeBefore = await tryConnectCdp({ port });
      expect(probeBefore).toBeDefined();
      await probeBefore?.close().catch(() => undefined);

      const client = await tryConnectCdp({ port });
      await client!.Runtime.runIfWaitingForDebugger();
      await closeRemoteInspector(client!);
      await client?.close().catch(() => undefined);

      // Give the kernel a beat to release the socket.
      await delay(200);

      const probeAfter = await tryConnectCdp({ port });
      expect(probeAfter).toBeUndefined();
    });
  });
});
