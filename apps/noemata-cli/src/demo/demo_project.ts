import path from 'node:path';
import type { DemoProfileName } from '@noemata/demo/profiles.ts';
import type { Project, ProjectConfig } from '@noemata/project-config/project_config.ts';
import { deriveDeploymentName } from '../project/deployment/deployment_name.ts';
import { getProject } from '../project/project_files.ts';
import { demoClusterName } from './cluster.ts';
import { demoStateDir, readDemoConfig } from './demo_config.ts';
import { DemoNotStartedError, InvalidDemoConfigError } from './demo_errors.ts';
import type { DemoClickHousePorts, DemoPorts } from './ports.ts';

/** The `--project` option of `demo stop`, `status`, and `rm`. */
export const DEMO_PROJECT_OPTION = {
  type: 'string',
  short: 'p',
  description:
    'Demo project directory. Defaults to the project that contains the current directory.',
} as const;

/** A demo project with its cluster name and kubeconfig path. */
export interface DemoProject {
  readonly project: Project;
  readonly profile: DemoProfileName;
  readonly ports: DemoPorts;
  /** The k3d cluster name derived from the deployment name. */
  readonly clusterName: string;
  /** The cluster's kubeconfig path. */
  readonly kubeconfig: string;
}

/** Returns the demo cluster's kubeconfig path in the project's state directory. */
export function demoKubeconfigFile(project: Project): string {
  return path.join(demoStateDir(project), 'kubeconfig');
}

/** Returns the file where `noemata demo start` writes k3d and kubectl output by default. */
export function demoStartLogFile(project: Project): string {
  return path.join(demoStateDir(project), 'start.log');
}

/**
 * Returns the demo project details, or `null` when `project` has no demo
 * config. The ports of an in-cluster ClickHouse come from the project's
 * `db.clickhouse.external`, and the profile and shop port from the demo config.
 */
export async function toDemoProject(project: Project): Promise<DemoProject | null> {
  const demo = await readDemoConfig(project);
  if (demo === null) {
    return null;
  }
  return {
    project,
    profile: demo.profile,
    ports: {
      shop: demo.shop_port,
      clickhouse: demo.clickhouse === 'remote' ? null : clickHousePorts(project),
    },
    clusterName: demoClusterName(deriveDeploymentName(project.config, project.worktreeName)),
    kubeconfig: demoKubeconfigFile(project),
  };
}

/** The ClickHouse host ports from the external connection `noemata demo start` writes. */
function clickHousePorts(project: Project): DemoClickHousePorts {
  const external = externalClickHouse(project.config);
  const http = external?.hosts === undefined ? NaN : Number(new URL(external.hosts).port);
  if (!Number.isInteger(http) || http <= 0 || external?.native_port === undefined) {
    throw new InvalidDemoConfigError(
      path.join(project.dir, 'noemata.json'),
      '`db.clickhouse.external` needs `hosts` with a port and `native_port`, which `noemata demo start` sets.',
    );
  }
  return { http, native: external.native_port };
}

function externalClickHouse(
  config: ProjectConfig,
): { hosts?: string; native_port?: number } | undefined {
  const clickhouse = config.db?.clickhouse;
  return clickhouse !== undefined && 'external' in clickhouse ? clickhouse.external : undefined;
}

/**
 * Finds the demo project at `projectDir`, or the project containing the
 * current directory when `projectDir` is unset. Throws when it has no demo
 * config.
 */
export async function findDemoProject(projectDir: string | undefined): Promise<DemoProject> {
  const start = path.resolve(projectDir ?? process.cwd());
  const project = await getProject(start);
  const demo = project === null ? null : await toDemoProject(project);
  if (demo === null) {
    throw new DemoNotStartedError(start);
  }
  return demo;
}
