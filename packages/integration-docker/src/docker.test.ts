import { existsSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { connect } from 'node:net';
import type * as NetModule from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import {
  type Contribution,
  type IntegrationContext,
  readIntegrationPackage,
  which,
} from '@noemata/integration-sdk';
import {
  makeTestContributeContext,
  type TestContributeContextHandle,
} from '@noemata/integration-sdk/testing';
import { requireDefinition } from '@noemata/integration-sdk/testing';

import type * as SDKModule from '@noemata/integration-sdk';

vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof NetModule>();
  return { ...actual, connect: vi.fn() };
});

vi.mock('@noemata/integration-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof SDKModule>();
  return { ...actual, which: vi.fn() };
});

import definition from './index.ts';
import type { DockerSettings } from './settings.ts';

const dockerIntegration = requireDefinition(definition);

describe.each<IntegrationContext['platform']>(['darwin', 'linux', 'win32'])(
  'dockerIntegration (%s)',
  (platform) => {
    let handle: TestContributeContextHandle<DockerSettings>;

    beforeEach(() => {
      handle = makeTestContributeContext({ platform });
      listenOn([]);
    });
    afterEach(() => {
      handle.cleanup();
      vi.clearAllMocks();
    });

    it('returns available: false when the docker binary is missing', async () => {
      (which as Mock).mockResolvedValue(undefined);
      expect(await dockerIntegration.probe(handle.ctx)).toEqual({ available: false });
    });

    it('returns available: false when no daemon listens on a candidate socket', async () => {
      (which as Mock).mockResolvedValue('/usr/local/bin/docker');
      listenOn([]);
      expect(await dockerIntegration.probe(handle.ctx)).toEqual({
        available: false,
        detail: 'the Docker daemon is not running',
      });
    });

    it('detects the first candidate socket a daemon listens on', async () => {
      const desktopSocket = path.join(handle.ctx.home, '.docker', 'run', 'docker.sock');
      (which as Mock).mockResolvedValue('/usr/local/bin/docker');
      listenOn([desktopSocket]);
      expect(await dockerIntegration.probe(handle.ctx)).toEqual({
        available: true,
        detail: 'binary at /usr/local/bin/docker',
        meta: { binaryPath: '/usr/local/bin/docker', socketPath: desktopSocket },
      });
    });

    it('contributes a note and no collector config when Docker is not running', async () => {
      expect(await dockerIntegration.contribute({ available: false }, handle.ctx)).toEqual({
        notes: [
          'Docker metrics are not collected because the Docker daemon is not running. Start Docker and run `noemata compose up` again.',
        ],
      });
    });

    // The contribute tests use a canned result to avoid filesystem-dependent behavior.
    const cannedDetection = {
      available: true as const,
      detail: 'binary at /usr/local/bin/docker',
      meta: { binaryPath: '/usr/local/bin/docker', socketPath: '/var/run/docker.sock' },
    };

    it('emits docker_stats/docker pointing at the detected unix socket', async () => {
      const contribution = await dockerIntegration.contribute(cannedDetection, handle.ctx);

      expect(contribution.collector?.receivers?.['docker_stats/docker']).toMatchObject({
        endpoint: 'unix:///var/run/docker.sock',
        api_version: '1.44',
        collection_interval: '30s',
      });
      expect(contribution.collector?.pipelines).toEqual({
        metrics: {
          receivers: ['docker_stats/docker'],
          processors: ['resource/docker'],
        },
      });
      expect(contribution.collector?.processors?.['resource/docker']).toEqual({
        attributes: [{ action: 'insert', key: 'service.name', value: 'docker' }],
      });
    });

    it('uses the detected non-default socket path when Docker Desktop is in use', async () => {
      const desktopDetection = {
        ...cannedDetection,
        meta: { ...cannedDetection.meta, socketPath: '/Users/dev/.docker/run/docker.sock' },
      };
      const contribution = await dockerIntegration.contribute(desktopDetection, handle.ctx);
      expect(contribution.collector?.receivers?.['docker_stats/docker']).toMatchObject({
        endpoint: 'unix:///Users/dev/.docker/run/docker.sock',
      });
    });

    it('enables every opt-in metric except the per-core multiplier', async () => {
      const contribution = await dockerIntegration.contribute(cannedDetection, handle.ctx);
      const names = enabledMetricNames(contribution);
      expect(names).toContain('container.cpu.limit');
      expect(names).toContain('container.cpu.throttling_data.throttled_time');
      expect(names).toContain('container.restarts');
      expect(names).toContain('container.network.io.usage.rx_errors');
      expect(names).toContain('container.memory.total_cache');
      expect(names).toContain('container.blockio.io_wait_time_recursive');
      expect(names).not.toContain('container.cpu.usage.percpu');
      // These groups are enabled by the receiver defaults.
      expect(names).not.toContain('container.cpu.utilization');
      expect(names).not.toContain('container.memory.percent');
    });

    it('applies disabled and enabled metric groups from project settings', async () => {
      handle = makeTestContributeContext({
        platform,
        settings: {
          metrics: { cgroup_memory: false, block_io_details: false, per_core_cpu: true },
        },
      });
      const contribution = await dockerIntegration.contribute(cannedDetection, handle.ctx);
      const names = enabledMetricNames(contribution);
      expect(names).toContain('container.cpu.usage.percpu');
      expect(names.filter((n) => n.startsWith('container.blockio.'))).toEqual([]);
      expect(names.filter((n) => n.startsWith('container.memory.'))).toEqual([
        'container.memory.fails',
        'container.memory.hierarchical_memory_limit',
        'container.memory.hierarchical_memsw_limit',
        'container.memory.usage.max',
      ]);
    });

    it('ships its frame pack through the manifest', async () => {
      const pkg = await readIntegrationPackage(path.resolve(import.meta.dirname, '..'));
      expect(pkg.integrations[0]?.manifest.frames).toBe('./frames');
      expect(existsSync(path.resolve(import.meta.dirname, '../frames'))).toBe(true);
    });
  },
);

/** Makes `connect` succeed for the listed Unix socket paths and emit an error for all other paths. */
function listenOn(socketPaths: string[]): void {
  (connect as Mock).mockImplementation(({ path: socketPath }: { path: string }) => {
    const socket = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), destroy: vi.fn() });
    queueMicrotask(() => {
      if (socketPaths.includes(socketPath)) {
        socket.emit('connect');
      } else {
        socket.emit('error', new Error('connect ECONNREFUSED'));
      }
    });
    return socket;
  });
}

/** Sorted names of the metrics the receiver config enables. */
function enabledMetricNames(contribution: Contribution): string[] {
  const receiver = contribution.collector?.receivers?.['docker_stats/docker'] as {
    metrics: Record<string, { enabled: boolean }>;
  };
  return Object.entries(receiver.metrics)
    .filter(([, { enabled }]) => enabled)
    .map(([name]) => name)
    .sort();
}
