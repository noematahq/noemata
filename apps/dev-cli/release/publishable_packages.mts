/** A package the release scripts publish to npm. */
export interface PublishablePackage {
  /** Package name as published on npm — passed to `pnpm --filter`. */
  name: string;
  /** Workspace-relative path to the package's manifest. */
  manifestPath: string;
  /** Workspace-relative path to the package's directory. */
  dir: string;
}

/**
 * Published packages in dependency order, with integration packages before
 * `noemata`.
 */
export const PUBLISHABLE: readonly PublishablePackage[] = [
  {
    name: '@noemata/integration-sdk',
    manifestPath: 'packages/integration-sdk/package.json',
    dir: 'packages/integration-sdk',
  },
  {
    name: '@noemata/integration-docker',
    manifestPath: 'packages/integration-docker/package.json',
    dir: 'packages/integration-docker',
  },
  {
    name: '@noemata/integrations',
    manifestPath: 'packages/integrations/package.json',
    dir: 'packages/integrations',
  },
  {
    name: '@noemata/vitest-instrumentation',
    manifestPath: 'packages/instrumentations/vitest/package.json',
    dir: 'packages/instrumentations/vitest',
  },
  { name: '@noemata/demo', manifestPath: 'packages/demo/package.json', dir: 'packages/demo' },
  { name: 'noemata', manifestPath: 'apps/noemata-cli/package.json', dir: 'apps/noemata-cli' },
];
