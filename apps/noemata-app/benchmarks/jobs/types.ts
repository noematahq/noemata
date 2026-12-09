export interface BenchmarkJob {
  job_id: string;
  project: string;
  region: string;
  zone: string;
  bucket: string;
  service_account: string;
  os_image: string;
  node_version: string;
  pnpm_version: string;
  max_duration_seconds: number;
  ticks: number;
  repeats: number;
  pacing_ms: number;
  revisions: {
    name: string;
    commit: string;
    harness_archive: string;
  }[];
  fixture_archive: string;
}

export interface Measurement {
  revision: string;
  mode: string;
  label: string;
  diagnostic: boolean;
}
export interface MeasurementResult extends Measurement {
  verification: string;
  occurrences: number;
  cpu_ms: number;
  wall_ms: number;
  peak_rss_bytes: number;
  peak_combined_heap_bytes: number;
  remaining_rss_bytes: number;
  remaining_heap_bytes: number;
  warmed: unknown;
}
export interface Artifact {
  path: string;
  bytes: number;
  sha256: string;
}
