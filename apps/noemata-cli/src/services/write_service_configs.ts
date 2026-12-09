import type { Project } from '@noemata/project-config/project_config.ts';
import { getWorktreePortOffset } from '@noemata/workspace/worktree.ts';
import { runsEmbeddedKeeper } from '../project/db/embedded_keeper.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { worktreeScopedConfig } from '../project/worktree_scope.ts';
import { writeProjectSchemas } from '../project/schema/write_schemas.ts';
import { loadProjectIntegrations } from '../integrations/load_integrations.ts';
import { updateGitignore } from '../project/update_gitignore.ts';
import { writeClickHouseConfig } from './clickhouse/write_config.ts';
import { writeCollectorConfig } from './collector/write_config.ts';
import { writeNoemataConfig } from './noemata/write_config.ts';

/**
 * Materialize a project's intent (`noemata.json`) into the runtime config
 * files consumed by each service: `config/server/server.yml`,
 * `config/clickhouse/`, and `config/collector/`. Also (re)generates the
 * project-local JSON Schemas under `.data/schemas/` that `noemata.json`
 * and `*.frame.json` validate against. Idempotent — safe to call from both
 * `config` and `up`.
 *
 * Also ensures `.gitignore` lists Noemata's local-state paths. The server
 * config carries the worktree scope, so a server started from it addresses
 * the worktree's file store and namespace.
 */
export async function writeServiceConfigs(project: Project): Promise<void> {
  const paths = getProjectPaths(project);
  const config = worktreeScopedConfig(project);
  const portOffset = getWorktreePortOffset(project.worktreeName);

  await updateGitignore(paths.root);

  await Promise.all([
    loadProjectIntegrations(paths.root, Object.keys(config.integrations?.packages ?? {})).then(
      ({ integrations }) => writeProjectSchemas(paths, integrations),
    ),
    writeNoemataConfig(paths, config, project.worktreeName),
    config.db
      ? writeClickHouseConfig(paths, config.db, { keeper: runsEmbeddedKeeper(config), portOffset })
      : Promise.resolve(),
    config.collect ? writeCollectorConfig(paths, config, config.db, portOffset) : Promise.resolve(),
  ]);
}
