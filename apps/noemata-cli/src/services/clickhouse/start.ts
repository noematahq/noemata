import { getWorktreePortOffset, resolveServicePort } from '@noemata/workspace/worktree.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { DEFAULT_CLICKHOUSE_HTTP_PORT } from '@noemata/project-config/db/db_clickhouse_config.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import { httpProbe } from '../process/probes.ts';
import { ServiceUnsupportedError, type ServiceStart } from '../service_start.ts';
import { DEFAULT_CLICKHOUSE_VERSION } from './defaults.ts';
import { ensureClickHouseInstalled } from './install.ts';

/**
 * Launch clickhouse-server with our managed `config.xml`. ClickHouse
 * auto-merges every `*.xml` in the sibling `config.d/` and `users.d/`
 * directories on top of it, so user overrides land without any extra
 * flags.
 *
 * The binary is resolved through clickhousectl (auto-installed and
 * cached under `~/.clickhouse/versions/<version>/clickhouse`). Docker
 * mode is not yet wired up; external mode is intentionally not
 * supervised here.
 */
export async function buildClickHouseStart(
  project: Project,
  paths: ProjectPaths,
): Promise<ServiceStart> {
  if (!project.config.db) {
    throw new ServiceUnsupportedError('ClickHouse is not configured for this project.');
  }

  const variant = fromExternalVariant(project.config.db.clickhouse);

  if (variant.type === 'external') {
    throw new ServiceUnsupportedError(
      'External ClickHouse instances are not managed by `noemata compose up`.',
    );
  }

  const version =
    'version' in variant.value
      ? (variant.value.version ?? DEFAULT_CLICKHOUSE_VERSION)
      : DEFAULT_CLICKHOUSE_VERSION;
  const binary = await ensureClickHouseInstalled(version, paths.versionsLock);

  // ClickHouse's `/ping` returns "Ok.\n" once the server is fully
  // initialized. A bare TCP connect would succeed earlier than that
  // (during socket bind, before init), so we use HTTP.
  const httpPort = resolveServicePort(
    variant.value.http_port,
    DEFAULT_CLICKHOUSE_HTTP_PORT,
    getWorktreePortOffset(project.worktreeName),
  );

  return {
    command: [binary, 'server', `--config-file=${paths.clickhouse.configFile}`],
    cwd: paths.root,
    readiness: { probe: httpProbe(`http://127.0.0.1:${httpPort}/ping`) },
  };
}
