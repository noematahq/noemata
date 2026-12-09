import { connect } from 'node:net';
import path from 'node:path';
import {
  type ContributeContext,
  defineIntegration,
  type IntegrationContext,
  type ProbeResult,
  which,
} from '@noemata/integration-sdk';
import type { DockerMetricsSettings, DockerSettings } from './settings.ts';

type MetricGroup = keyof DockerMetricsSettings | 'always';

/** Metrics disabled by receiver defaults and grouped by `metrics` settings. Includes cgroup v1 and v2 names when they differ. */
const OPT_IN_METRICS: ReadonlyArray<{ metric: string; group: MetricGroup }> = [
  // Emitted for containers with a configured CPU quota.
  { metric: 'container.cpu.limit', group: 'always' },
  { metric: 'container.cpu.logical.count', group: 'always' },
  { metric: 'container.cpu.shares', group: 'always' },
  // These measurements report CPU quota throttling.
  { metric: 'container.cpu.throttling_data.periods', group: 'always' },
  { metric: 'container.cpu.throttling_data.throttled_periods', group: 'always' },
  { metric: 'container.cpu.throttling_data.throttled_time', group: 'always' },
  { metric: 'container.cpu.usage.system', group: 'always' },
  { metric: 'container.memory.fails', group: 'always' },
  { metric: 'container.memory.hierarchical_memory_limit', group: 'always' },
  { metric: 'container.memory.hierarchical_memsw_limit', group: 'always' },
  { metric: 'container.memory.usage.max', group: 'always' },
  { metric: 'container.pids.count', group: 'always' },
  { metric: 'container.pids.limit', group: 'always' },
  { metric: 'container.restarts', group: 'always' },
  { metric: 'container.uptime', group: 'always' },
  { metric: 'container.network.io.usage.rx_errors', group: 'always' },
  { metric: 'container.network.io.usage.rx_packets', group: 'always' },
  { metric: 'container.network.io.usage.tx_errors', group: 'always' },
  { metric: 'container.network.io.usage.tx_packets', group: 'always' },
  { metric: 'container.memory.active_anon', group: 'cgroup_memory' },
  { metric: 'container.memory.active_file', group: 'cgroup_memory' },
  { metric: 'container.memory.anon', group: 'cgroup_memory' },
  { metric: 'container.memory.cache', group: 'cgroup_memory' },
  { metric: 'container.memory.dirty', group: 'cgroup_memory' },
  { metric: 'container.memory.inactive_anon', group: 'cgroup_memory' },
  { metric: 'container.memory.inactive_file', group: 'cgroup_memory' },
  { metric: 'container.memory.mapped_file', group: 'cgroup_memory' },
  { metric: 'container.memory.pgfault', group: 'cgroup_memory' },
  { metric: 'container.memory.pgmajfault', group: 'cgroup_memory' },
  { metric: 'container.memory.pgpgin', group: 'cgroup_memory' },
  { metric: 'container.memory.pgpgout', group: 'cgroup_memory' },
  { metric: 'container.memory.rss', group: 'cgroup_memory' },
  { metric: 'container.memory.rss_huge', group: 'cgroup_memory' },
  { metric: 'container.memory.total_active_anon', group: 'cgroup_memory' },
  { metric: 'container.memory.total_active_file', group: 'cgroup_memory' },
  { metric: 'container.memory.total_cache', group: 'cgroup_memory' },
  { metric: 'container.memory.total_dirty', group: 'cgroup_memory' },
  { metric: 'container.memory.total_inactive_anon', group: 'cgroup_memory' },
  { metric: 'container.memory.total_inactive_file', group: 'cgroup_memory' },
  { metric: 'container.memory.total_mapped_file', group: 'cgroup_memory' },
  { metric: 'container.memory.total_pgfault', group: 'cgroup_memory' },
  { metric: 'container.memory.total_pgmajfault', group: 'cgroup_memory' },
  { metric: 'container.memory.total_pgpgin', group: 'cgroup_memory' },
  { metric: 'container.memory.total_pgpgout', group: 'cgroup_memory' },
  { metric: 'container.memory.total_rss', group: 'cgroup_memory' },
  { metric: 'container.memory.total_rss_huge', group: 'cgroup_memory' },
  { metric: 'container.memory.total_unevictable', group: 'cgroup_memory' },
  { metric: 'container.memory.total_writeback', group: 'cgroup_memory' },
  { metric: 'container.memory.unevictable', group: 'cgroup_memory' },
  { metric: 'container.memory.writeback', group: 'cgroup_memory' },
  { metric: 'container.blockio.io_merged_recursive', group: 'block_io_details' },
  { metric: 'container.blockio.io_queued_recursive', group: 'block_io_details' },
  { metric: 'container.blockio.io_service_time_recursive', group: 'block_io_details' },
  { metric: 'container.blockio.io_serviced_recursive', group: 'block_io_details' },
  { metric: 'container.blockio.io_time_recursive', group: 'block_io_details' },
  { metric: 'container.blockio.io_wait_time_recursive', group: 'block_io_details' },
  { metric: 'container.blockio.sectors_recursive', group: 'block_io_details' },
  // The one metric here with a multiplier: cores × containers per scrape.
  { metric: 'container.cpu.usage.percpu', group: 'per_core_cpu' },
];

/** Groups collected unless the project turns them off. `per_core_cpu` is opt-in. */
const GROUP_DEFAULTS: Record<MetricGroup, boolean> = {
  always: true,
  cgroup_memory: true,
  block_io_details: true,
  per_core_cpu: false,
};

function enabledMetrics(
  config: DockerMetricsSettings | undefined,
): Record<string, { enabled: true }> {
  return Object.fromEntries(
    OPT_IN_METRICS.filter(
      ({ group }) => group === 'always' || (config?.[group] ?? GROUP_DEFAULTS[group]),
    ).map(({ metric }) => [metric, { enabled: true }]),
  );
}

interface DockerMeta {
  /** Present when the Docker CLI is available during detection. */
  binaryPath?: string;
  socketPath: string;
}

/** Docker socket paths checked by {@link findSocket}, in preference order. */
function socketCandidates(ctx: IntegrationContext): string[] {
  const list = ['/var/run/docker.sock', path.join(ctx.home, '.docker', 'run', 'docker.sock')];
  if (ctx.platform === 'darwin') {
    list.push(path.join(ctx.home, '.colima', 'default', 'docker.sock'));
  }
  return list;
}

const SOCKET_CONNECT_TIMEOUT_MS = 1000;

/** Checks whether a process accepts connections on the Unix socket at `socketPath`. */
function acceptsConnections(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ path: socketPath });
    const settle = (accepted: boolean) => {
      socket.destroy();
      resolve(accepted);
    };
    socket.setTimeout(SOCKET_CONNECT_TIMEOUT_MS, () => settle(false));
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
  });
}

/**
 * Finds the first candidate socket with a daemon accepting connections.
 * Docker Desktop leaves its socket file on disk after it quits, so file
 * existence does not show whether the daemon is running.
 */
async function findSocket(ctx: IntegrationContext): Promise<string | undefined> {
  const candidates = socketCandidates(ctx);
  const accepted = await Promise.all(candidates.map(acceptsConnections));
  return candidates.find((_, index) => accepted[index]);
}

export default defineIntegration({
  async probe(ctx): Promise<ProbeResult<DockerMeta>> {
    const [binaryPath, socketPath] = await Promise.all([which('docker'), findSocket(ctx)]);
    if (!binaryPath) {
      return { available: false };
    }
    if (!socketPath) {
      return { available: false, detail: 'the Docker daemon is not running' };
    }
    return {
      available: true,
      detail: `binary at ${binaryPath}`,
      meta: { binaryPath, socketPath },
    };
  },

  contribute(probe, ctx: ContributeContext<DockerSettings>) {
    const meta = probe.meta;
    // The `docker_stats` receiver connects when the collector starts, and a
    // failed connection stops the whole collector.
    if (!meta) {
      return {
        notes: [
          'Docker metrics are not collected because the Docker daemon is not running. Start Docker and run `noemata compose up` again.',
        ],
      };
    }
    return {
      collector: {
        receivers: {
          'docker_stats/docker': {
            endpoint: `unix://${meta.socketPath}`,
            api_version: '1.44',
            collection_interval: '30s',
            metrics: enabledMetrics(ctx.settings.metrics),
          },
        },
        processors: {
          'resource/docker': {
            attributes: [{ action: 'insert', key: 'service.name', value: 'docker' }],
          },
        },
        pipelines: {
          metrics: { receivers: ['docker_stats/docker'], processors: ['resource/docker'] },
        },
      },
      notes: [
        `Using Docker socket at ${meta.socketPath}. The collector needs read access; on Linux add the collector user to the \`docker\` group.`,
      ],
    };
  },
});
