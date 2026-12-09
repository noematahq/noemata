/** Metric groups beyond the `hostmetrics` receiver's defaults; see `settings.schema.json`. */
export interface HostmetricsMetricsSettings {
  cpu_frequency?: boolean;
  hugepages?: boolean;
  conntrack?: boolean;
  process_details?: boolean;
}

/** Receiver scrapers, all enabled unless set to `false`. */
export const HOSTMETRICS_SCRAPERS = [
  'cpu',
  'memory',
  'disk',
  'filesystem',
  'network',
  'load',
  'paging',
  'processes',
  'system',
  'process',
] as const;

export type HostmetricsScraper = (typeof HOSTMETRICS_SCRAPERS)[number];

/** Settings for whether and how the `hostmetrics` receiver scrapes. */
export interface HostmetricsReceiverSettings {
  enabled: boolean;
  /** A duration such as `30s` or `5m` (`ms`, `s`, `m`, `h` or `d`). */
  collection_interval?: string;
  scrapers?: Partial<Record<HostmetricsScraper, boolean>>;
}

/** The `hostmetrics` entry under `integrations.installed`. */
export interface HostmetricsSettings {
  receiver?: HostmetricsReceiverSettings;
  metrics?: HostmetricsMetricsSettings;
}
