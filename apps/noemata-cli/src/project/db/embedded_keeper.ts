import type { ProjectConfig } from '@noemata/project-config/project_config.ts';

/**
 * Whether the managed ClickHouse binary runs embedded Keeper. It does for an
 * `fs.remote` project, whose deployment coordinates through KeeperMap. An
 * `fs.local` deployment keeps its coordination on disk and needs no Keeper.
 */
export function runsEmbeddedKeeper(config: Pick<ProjectConfig, 'db' | 'fs'>): boolean {
  return (
    config.db !== undefined &&
    'binary' in config.db.clickhouse &&
    config.fs !== undefined &&
    'remote' in config.fs
  );
}
