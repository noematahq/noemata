import {
  type ContributeContext,
  defineIntegration,
  type ProbeResult,
} from '@noemata/integration-sdk';
import {
  HOSTMETRICS_SCRAPERS,
  type HostmetricsMetricsSettings,
  type HostmetricsScraper,
  type HostmetricsSettings,
} from './settings.ts';

interface HostmetricsMeta {
  /** Process-name prefixes included by the `process` scraper. An empty list includes all processes. */
  processNames: string[];
}

type MetricGroup = keyof HostmetricsMetricsSettings | 'always';

/** Metrics enabled by scraper and settings group. */
const OPT_IN_METRICS: ReadonlyArray<{ scraper: string; metric: string; group: MetricGroup }> = [
  // CPU counts are capacity metrics. Listing the upstream default logical
  // count here keeps behavior consistent across collector versions.
  // `system.cpu.time` cannot provide these counts. Kubernetes node agents omit
  // the `cpu` attribute needed to count logical CPUs.
  { scraper: 'cpu', metric: 'system.cpu.logical.count', group: 'always' },
  { scraper: 'cpu', metric: 'system.cpu.physical.count', group: 'always' },
  { scraper: 'cpu', metric: 'system.cpu.frequency', group: 'cpu_frequency' },
  { scraper: 'memory', metric: 'system.linux.memory.available', group: 'always' },
  { scraper: 'memory', metric: 'system.linux.memory.dirty', group: 'always' },
  { scraper: 'memory', metric: 'system.memory.linux.shared', group: 'always' },
  { scraper: 'memory', metric: 'system.memory.page_size', group: 'always' },
  { scraper: 'memory', metric: 'system.memory.linux.hugepages.limit', group: 'hugepages' },
  { scraper: 'memory', metric: 'system.memory.linux.hugepages.page_size', group: 'hugepages' },
  { scraper: 'memory', metric: 'system.memory.linux.hugepages.reserved', group: 'hugepages' },
  { scraper: 'memory', metric: 'system.memory.linux.hugepages.surplus', group: 'hugepages' },
  { scraper: 'memory', metric: 'system.memory.linux.hugepages.usage', group: 'hugepages' },
  { scraper: 'network', metric: 'system.network.conntrack.count', group: 'conntrack' },
  { scraper: 'network', metric: 'system.network.conntrack.max', group: 'conntrack' },
  // These always-on metrics work on macOS and Linux. `process_details` contains
  // per-PID metrics and is opt-in to control volume.
  { scraper: 'process', metric: 'process.open_file_descriptors', group: 'always' },
  { scraper: 'process', metric: 'process.threads', group: 'always' },
  { scraper: 'process', metric: 'process.context_switches', group: 'process_details' },
  { scraper: 'process', metric: 'process.disk.operations', group: 'process_details' },
  { scraper: 'process', metric: 'process.handles', group: 'process_details' },
  { scraper: 'process', metric: 'process.paging.faults', group: 'process_details' },
  { scraper: 'process', metric: 'process.signals_pending', group: 'process_details' },
  { scraper: 'process', metric: 'process.uptime', group: 'process_details' },
];

/** Groups collected unless the project turns them off. `process_details` is opt-in. */
const GROUP_DEFAULTS: Record<MetricGroup, boolean> = {
  always: true,
  cpu_frequency: true,
  hugepages: true,
  conntrack: true,
  process_details: false,
};

const DEFAULT_COLLECTION_INTERVAL = '30s';

// TODO: Move the time utilities in `@noemata/std` (`duration.ts`, `timerange/`)
// into their own package and bundle it in `@noemata/integrations`, so this
// file and the settings schema's `collection_interval` pattern can use
// `parseDuration` and `DURATION_PATTERN` instead of copies.
/**
 * Converts an authored duration (`ms`, `s`, `m`, `h` or `d`, as the settings
 * schema's pattern allows) to a collector duration, which has no `d` unit.
 */
function collectorDuration(duration: string): string {
  const days = /^([1-9][0-9]*)d$/.exec(duration);
  return days ? `${Number(days[1]) * 24}h` : duration;
}

/** Filesystem types excluded from host volume metrics. */
const EXCLUDED_FS_TYPES = [
  'autofs',
  'binfmt_misc',
  'bpf',
  'cgroup',
  'cgroup2',
  'configfs',
  'debugfs',
  'devfs',
  'devpts',
  'devtmpfs',
  'fusectl',
  'hugetlbfs',
  'iso9660',
  'mqueue',
  'nsfs',
  'nullfs',
  'overlay',
  'proc',
  'procfs',
  'pstore',
  'securityfs',
  'selinuxfs',
  'squashfs',
  'sysfs',
  'tmpfs',
  'tracefs',
];

/**
 * `metrics: { <name>: { enabled: true } }` blocks per scraper, for the groups
 * this project collects. A scraper with nothing to enable is absent.
 */
function metricsByScraper(
  config: HostmetricsMetricsSettings | undefined,
): Record<string, Record<string, { enabled: true }>> {
  const byScraper: Record<string, Record<string, { enabled: true }>> = {};
  for (const { scraper, metric, group } of OPT_IN_METRICS) {
    const enabled = group === 'always' ? true : (config?.[group] ?? GROUP_DEFAULTS[group]);
    if (!enabled) {
      continue;
    }
    byScraper[scraper] = { ...byScraper[scraper], [metric]: { enabled: true } };
  }
  return byScraper;
}

/**
 * Configures the hostmetrics receiver and its CPU, memory, disk, filesystem,
 * network, paging, process, and system scrapers. The `claude_code` and
 * `codex` integrations require this integration. Configure
 * it under `integrations.installed.hostmetrics`. The contribution omits the
 * receiver when `receiver.enabled` is false or all scrapers are disabled.
 *
 * The integration adds no frames or `service.name`. Host dashboards and views
 * are provided by `@opentelemetry`; host identity comes from `host.name` or
 * `k8s.node.name` set by resource detection.
 */
export default defineIntegration({
  async probe(ctx): Promise<ProbeResult<HostmetricsMeta>> {
    return {
      available: true,
      detail: `${ctx.platform} ${ctx.arch}`,
      meta: { processNames: [] },
    };
  },

  contribute(probe, ctx: ContributeContext<HostmetricsSettings>) {
    const receiver = ctx.settings.receiver ?? { enabled: true };
    const scraperNames = HOSTMETRICS_SCRAPERS.filter((name) => receiver.scrapers?.[name] ?? true);
    if (!receiver.enabled || scraperNames.length === 0) {
      return {};
    }
    const meta = probe.meta ?? { processNames: [] };
    const metrics = metricsByScraper(ctx.settings.metrics);
    // On macOS and unprivileged Linux, process metadata syscalls can fail with
    // `invalid argument` for protected processes. Per-error flags do not cover
    // these failures. Mute process scraper errors; readable processes still
    // produce metrics.
    const processScraper: Record<string, unknown> = {
      mute_process_all_errors: true,
      metrics: metrics['process'],
    };
    if (meta.processNames.length > 0) {
      processScraper['include'] = {
        match_type: 'regexp',
        names: meta.processNames.map((name) => `${name}.*`),
      };
    }

    const scraper = (name: HostmetricsScraper): Record<string, unknown> => {
      if (name === 'process') {
        return processScraper;
      }
      const config: Record<string, unknown> = metrics[name] ? { metrics: metrics[name] } : {};
      if (name === 'filesystem') {
        config['exclude_fs_types'] = { match_type: 'strict', fs_types: EXCLUDED_FS_TYPES };
      }
      return config;
    };

    return {
      collector: {
        receivers: {
          'host_metrics/hostmetrics': {
            collection_interval: collectorDuration(
              receiver.collection_interval ?? DEFAULT_COLLECTION_INTERVAL,
            ),
            scrapers: Object.fromEntries(scraperNames.map((name) => [name, scraper(name)])),
          },
        },
        pipelines: {
          metrics: {
            receivers: ['host_metrics/hostmetrics'],
          },
        },
      },
    };
  },
});
