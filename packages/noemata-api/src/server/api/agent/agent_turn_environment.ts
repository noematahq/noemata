import { NOEMATA_PROJECT_DIR_ENV } from '@noemata/app-config/config_files.ts';
import { NOEMATA_AGENT_SESSION_ID_ENV } from './agent_activity.ts';

/** Prefix of environment variables used to configure Noemata processes. */
const NOEMATA_ENV_PREFIX = 'NOEMATA_';

/** Node.js variables that configure the server process. */
const SERVER_NODE_ENV_NAMES: ReadonlySet<string> = new Set(['NODE_OPTIONS', 'NODE_ENV']);

/**
 * Returns the environment for an agent turn. It keeps non-`NOEMATA_*`
 * variables except `NODE_OPTIONS` and `NODE_ENV`. It preserves
 * `NOEMATA_PROJECT_DIR` and sets `NOEMATA_AGENT_SESSION_ID` to `sessionId`.
 * A null session ID is used for provider reads that cannot run a turn.
 *
 * Server credentials, encryption keys, and process markers are among the
 * removed `NOEMATA_*` variables.
 */
export function agentTurnEnvironment(
  serverEnv: NodeJS.ProcessEnv,
  sessionId: string | null,
): NodeJS.ProcessEnv {
  const inherited = Object.entries(serverEnv).filter(
    ([name]) =>
      !SERVER_NODE_ENV_NAMES.has(name) &&
      (!name.startsWith(NOEMATA_ENV_PREFIX) || name === NOEMATA_PROJECT_DIR_ENV),
  );
  return {
    ...Object.fromEntries(inherited),
    ...(sessionId !== null && { [NOEMATA_AGENT_SESSION_ID_ENV]: sessionId }),
  };
}
