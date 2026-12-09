import fsp from 'node:fs/promises';
import path from 'node:path';
import { DEMO_PROFILE_NAMES, type DemoProfileName } from '@noemata/demo/profiles.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import { createValidatorFromSchema, ts } from '@noemata/tinyschema';
import { getProjectPaths } from '../project/project_paths.ts';
import { InvalidDemoConfigError } from './demo_errors.ts';

/**
 * Where the demo's ClickHouse runs: `cluster` in the k3d cluster, or `remote`
 * at the address in the project's `db.clickhouse.external`.
 */
export type DemoClickHouseLocation = 'cluster' | 'remote';

/**
 * What `noemata demo start` records about a project's cluster that the
 * project config does not hold. The ClickHouse address is in
 * `db.clickhouse.external`.
 */
export interface DemoConfig {
  /** Shop components the cluster runs, fixed while the cluster exists. */
  profile: DemoProfileName;
  /** Host port the cluster publishes the shop on. */
  shop_port: number;
  /**
   * Where the demo's ClickHouse runs, fixed while the cluster exists. Configs
   * written before remote ClickHouse support omit it; their ClickHouse runs in
   * the cluster.
   */
  clickhouse?: DemoClickHouseLocation;
}

const demoConfigSchema = ts.exact<DemoConfig>()(
  ts.object(
    {
      profile: ts.string([...DEMO_PROFILE_NAMES]),
      shop_port: ts.number({ minimum: 1, maximum: 65535 }),
      clickhouse: ts.string(['cluster', 'remote']),
    },
    { required: ['profile', 'shop_port'], additionalProperties: false },
  ),
);

let validator: ReturnType<typeof createValidatorFromSchema> | undefined;

/** The demo directory in the project's state directory, beside the kubeconfig. */
export function demoStateDir(project: Project): string {
  return path.join(getProjectPaths(project).stateDir, 'demo');
}

/** Returns the project's demo config, or `null` when `noemata demo start` did not create it. */
export async function readDemoConfig(project: Project): Promise<DemoConfig | null> {
  const file = path.join(demoStateDir(project), 'config.json');
  let content: string;
  try {
    content = await fsp.readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  let document: unknown;
  try {
    document = JSON.parse(content);
  } catch (cause) {
    throw new InvalidDemoConfigError(file, 'Invalid JSON.', { cause });
  }
  validator ??= createValidatorFromSchema(demoConfigSchema);
  const result = validator.validate(document);
  if (!result.valid) {
    throw new InvalidDemoConfigError(
      file,
      result.errors
        .map(({ instanceLocation, error }) => `${instanceLocation}: ${error}`)
        .join('; '),
    );
  }
  return document as DemoConfig;
}

export async function writeDemoConfig(project: Project, config: DemoConfig): Promise<void> {
  const dir = demoStateDir(project);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
}
