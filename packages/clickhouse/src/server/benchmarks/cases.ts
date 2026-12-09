export const EPOCH = Date.UTC(2026, 8, 17, 12);
export const OCCURRENCES = 24;
export const ROUTES = {
  services: '@opentelemetry/services',
  hosts: '@opentelemetry/hosts',
  overview: '@opentelemetry/services/service-0/overview',
} as const;
export type ResourceMode = 'raw' | 'rollup' | 'edges' | 'coverage';
export type Workload =
  | { page: keyof typeof ROUTES; resources: 'raw' | 'rollup' }
  | { workflow: 'burn' | 'threshold' | 'changes'; resources: ResourceMode };
export const CASES: Record<string, Workload> = {
  'services-raw': { page: 'services', resources: 'raw' },
  'services-rollup': { page: 'services', resources: 'rollup' },
  'hosts-raw': { page: 'hosts', resources: 'raw' },
  'overview-raw': { page: 'overview', resources: 'raw' },
  'overview-rollup': { page: 'overview', resources: 'rollup' },
  ...Object.fromEntries(
    (['burn', 'threshold', 'changes'] as const).flatMap((workflow) =>
      (['raw', 'rollup', 'edges', 'coverage'] as const).map((resources) => [
        `${workflow}-${resources}`,
        { workflow, resources },
      ]),
    ),
  ),
};
/**
 * The end of workflow occurrence `index`, in one-minute steps from 90 minutes
 * before {@link EPOCH}. A `coverage` case starts 12 minutes before {@link EPOCH},
 * where the installed rollups' coverage ends, and an `edges` case ends each
 * window 17.037 seconds after a minute boundary.
 */
export function occurrenceEnd(resources: ResourceMode, index: number): number {
  return (
    EPOCH -
    (resources === 'coverage' ? 12 : 90) * 60_000 +
    index * 60_000 +
    (resources === 'edges' ? 17_037 : 0)
  );
}
