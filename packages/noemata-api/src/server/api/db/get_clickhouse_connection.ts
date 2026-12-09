import type { FastifyAPIRequestOf } from '@noemata/noemata-api/fastify/types.ts';
import { InternalError } from '@noemata/tinyschema/oats';
import type { AuthenticatedAPI } from '../auth/auth_context.ts';

/**
 * The request's `asCurrentUser` connection, narrowed to ClickHouse — the only
 * backend the `/internal/db/clickhouse/*` routes speak. Imported lazily so
 * the ClickHouse client stays off the server's startup path.
 */
export async function getClickHouseConnection(request: FastifyAPIRequestOf<AuthenticatedAPI>) {
  const { ClickHouseConnection } = await import('@noemata/clickhouse/client/connection.ts');

  const connection = request.context.client.asCurrentUser;
  if (!(connection instanceof ClickHouseConnection)) {
    const name = connection.constructor.name;
    throw new InternalError(`Expected a ClickHouse connection, found ${name} instead`);
  }
  return connection;
}
