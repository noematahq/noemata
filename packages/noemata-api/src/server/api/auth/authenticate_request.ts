import type { IncomingHttpHeaders } from 'node:http';
import parseBasicAuth from 'basic-auth';
import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import { addSpanAttributes } from '@noemata/telemetry';
import { ATTR_NOEMATA_USER_ID } from '@noemata/telemetry/semconv';
import {
  resolveRequestAccess,
  resolveRequestIdentity,
} from '@noemata/deployment/auth/request_identity.ts';
import { userIdFromUsername } from '../../resolve_user_id.ts';
import type { APIContext } from '../context/api_context.ts';
import type { SessionContext } from '../session/create_session_context_plugin.ts';
import type { AuthenticatedAPIContext } from './auth_context.ts';
import { RequestClient } from './request_client.ts';
import { validateAuth } from './validate_auth.ts';

/**
 * Resolves the user of a request from the methods that `api.authentication`
 * enables (see `resolveRequestIdentity`), and returns the user with the
 * request's database connection (see `resolveRequestAccess`). Returns `null`
 * when the request has no user, or lacks credentials that the settings of
 * its authentication method need.
 *
 * Before this function returns, the server checks these credentials against
 * the database:
 *
 * - Basic header credentials. For `run_as: user`, the check is skipped when
 *   `route.databaseChecksCredentials` is set because the route's statement
 *   checks the credentials.
 * - Those of a session with `verify: every_request`.
 *
 * A rejected check throws as `validateAuth` does.
 */
export async function authenticateRequest(
  context: SessionContext & APIContext,
  raw: { headers: IncomingHttpHeaders },
  route: {
    /**
     * Whether the route answers only from statements that run with the
     * request's credentials under `run_as: user`. This is the route's
     * `config.databaseChecksCredentials` value.
     */
    databaseChecksCredentials: boolean;
  },
): Promise<AuthenticatedAPIContext | null> {
  const { config, channel } = context;
  const { authentication, instanceIdentity } = context.security;

  // A Basic header with an empty username (e.g. `Authorization: Basic Og==`)
  // counts as no header.
  const header = parseBasicAuth(raw);
  const request = resolveRequestIdentity({
    authentication,
    instanceIdentity,
    headerAuth:
      header && header.name !== '' ? { username: header.name, password: header.pass } : null,
    sessionUser: context.activeSession.user,
  });
  if (request === null) {
    return null;
  }
  const access = resolveRequestAccess({ authentication, instanceIdentity, request });
  if (access === null) {
    return null;
  }

  const userId = userIdFromUsername(request.username);
  if (userId) {
    addSpanAttributes({ [ATTR_NOEMATA_USER_ID]: userId });
  }

  const database = defaultDatabaseOf(config.db);
  const { credentials } = request;
  // One check per request, shared by the check below and the routes that ask.
  let validation: Promise<void> | null = null;
  const validateCredentials = () =>
    (validation ??=
      credentials === null
        ? Promise.resolve()
        : validateAuth(channel, credentials, database, context.signal));
  // With `run_as: user`, ClickHouse checks a Basic header on a statement that
  // runs as the user. Some routes can answer without such a statement.
  const uncheckedHeader = request.method === 'basic' && !route.databaseChecksCredentials;
  if (access.verify || uncheckedHeader) {
    await validateCredentials();
  }

  return {
    user: { username: request.username },
    validateCredentials,
    runAs: access.runAs,
    client: new RequestClient(channel, { auth: access.connectAs, database }),
  };
}
