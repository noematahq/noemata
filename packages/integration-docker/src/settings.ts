/** Metric groups beyond the `docker_stats` receiver's defaults; see `settings.schema.json`. */
export interface DockerMetricsSettings {
  cgroup_memory?: boolean;
  block_io_details?: boolean;
  per_core_cpu?: boolean;
}

/** The `docker` entry under `integrations.installed`. */
export interface DockerSettings {
  metrics?: DockerMetricsSettings;
}
