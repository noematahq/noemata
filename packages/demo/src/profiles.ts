/** Shop profiles available to `noemata demo start`. */
export const DEMO_PROFILE_NAMES = ['full', 'standard', 'slim'] as const;

export type DemoProfileName = (typeof DEMO_PROFILE_NAMES)[number];

export interface DemoProfile {
  readonly name: DemoProfileName;
  readonly description: string;
  /**
   * Estimated Docker Desktop VM memory required to schedule every pod. The
   * estimate sums pod requests, ClickHouse, collectors, and k3s, then rounds
   * up to a whole GiB. The chart declares limits, which Kubernetes also uses
   * as requests when no requests are specified.
   */
  readonly required_docker_memory_bytes: number;
}

const GIB = 1024 ** 3;

export const DEMO_PROFILES: readonly DemoProfile[] = [
  {
    name: 'full',
    description: 'All shop components, matching the demo.noemata.sh deployment.',
    required_docker_memory_bytes: 11 * GIB,
  },
  {
    name: 'standard',
    description: 'The shop without the AI assistant, telemetry-docs, and opamp-server.',
    required_docker_memory_bytes: 9 * GIB,
  },
  {
    name: 'slim',
    description: 'The standard profile without the Kafka pipeline and with two Locust users.',
    required_docker_memory_bytes: 7 * GIB,
  },
];
