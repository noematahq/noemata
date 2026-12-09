import { resolveServicePort } from '@noemata/workspace/worktree.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import {
  DEFAULT_CLICKHOUSE_HTTP_PORT,
  type ProjectClickHouseConfig,
} from '@noemata/project-config/db/db_clickhouse_config.ts';

/**
 * The HTTP endpoint of the project's ClickHouse. `portOffset` is the worktree
 * port offset of the project, which a managed instance adds to an `'auto'`
 * port.
 */
export function deriveClickHouseHosts(db: ProjectClickHouseConfig, portOffset: number): string {
  const variant = fromExternalVariant(db.clickhouse);
  if (variant.type === 'external') {
    return (
      variant.value.hosts ??
      `http://127.0.0.1:${variant.value.http_port ?? DEFAULT_CLICKHOUSE_HTTP_PORT}`
    );
  }
  const httpPort = resolveServicePort(
    variant.value.http_port,
    DEFAULT_CLICKHOUSE_HTTP_PORT,
    portOffset,
  );
  return `http://127.0.0.1:${httpPort}`;
}
