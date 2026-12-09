import * as clack from '@clack/prompts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../project/project_paths.ts';
import { ensureClickHouseInstalled } from '../services/clickhouse/install.ts';
import { DEFAULT_CLICKHOUSE_VERSION } from '../services/clickhouse/defaults.ts';
import { ensureCollectorInstalled } from '../services/collector/install.ts';
import { DEFAULT_COLLECTOR_VERSION } from '../services/collector/defaults.ts';

/**
 * Download and cache the managed service binaries (ClickHouse, OTel collector)
 * as part of configuration, so the first `noemata compose up` starts without a download.
 *
 * Only managed local binaries are provisioned — external instances have nothing
 * to install and Docker isn't supported yet. Each install is idempotent: a
 * subsequent `noemata compose up` runs the same check and finds the locked version
 * already present, so it never re-downloads. Runs sequentially because each
 * installer drives its own spinner.
 */
export async function provisionManagedBinaries(
  project: Project,
  paths: ProjectPaths,
): Promise<void> {
  await installManaged(() => installClickHouse(project, paths));
  await installManaged(() => installCollector(project, paths));
}

/**
 * Run a binary install best-effort. Provisioning is an optimization — the
 * config is already written — so a failure here (offline, unsupported
 * platform, download error) downgrades to a warning: the first `noemata compose up`
 * runs the same install and can surface a hard error then.
 */
async function installManaged(install: () => Promise<void>): Promise<void> {
  try {
    await install();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    clack.log.warn(`Could not pre-install a managed binary: ${message}
It will be installed on the first \`noemata compose up\`.`);
  }
}

async function installClickHouse(project: Project, paths: ProjectPaths): Promise<void> {
  if (!project.config.db) {
    return;
  }
  const variant = fromExternalVariant(project.config.db.clickhouse);
  if (variant.type !== 'binary') {
    return;
  }
  const version = variant.value.version ?? DEFAULT_CLICKHOUSE_VERSION;
  await ensureClickHouseInstalled(version, paths.versionsLock);
}

async function installCollector(project: Project, paths: ProjectPaths): Promise<void> {
  const collector = project.config.collect?.collector;
  if (!collector) {
    return;
  }
  const variant = fromExternalVariant(collector);
  if (variant.type !== 'binary') {
    return;
  }
  const version = variant.value.version ?? DEFAULT_COLLECTOR_VERSION;
  await ensureCollectorInstalled(version, paths.versionsLock);
}
