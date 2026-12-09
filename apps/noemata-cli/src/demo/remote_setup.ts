import path from 'node:path';
import * as clack from '@clack/prompts';
import { ENV_FILE_NAME } from '@noemata/deployment/env/env_file.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import { accountEnv } from '../init/env/account_credentials.ts';
import { runClickHouseAccountStep } from '../init/steps/db/clickhouse_account_step.ts';
import { NOEMATA_PASSWORD, NOEMATA_USERNAME } from '../project/current_user.ts';
import { assertClickHouseAccountAccepted } from '../project/db/check_clickhouse_account.ts';
import { detectClickHouseCompatibility } from '../project/db/detect_clickhouse_compatibility.ts';
import { answerOrExit } from '../util/answer_or_exit.ts';
import {
  type CloudService,
  cloudPrometheusEndpoint,
  findCloudService,
  isClickHouseCloudHost,
} from './cloud_service.ts';
import type { DemoRemoteClickHouse } from './project.ts';

/** The collector reads the Prometheus endpoint's basic-auth credentials from these `.env` keys. */
const PROMETHEUS_USERNAME = 'CLICKHOUSE_PROMETHEUS_USERNAME';
const PROMETHEUS_PASSWORD = 'CLICKHOUSE_PROMETHEUS_PASSWORD';

/** The HTTPS port of a ClickHouse Cloud service. */
const CLOUD_HTTPS_PORT = '8443';

/** The native port when the server is not a ClickHouse Cloud service the API key can read. */
const DEFAULT_NATIVE_PORT = { https: 9440, http: 9000 } as const;

/**
 * Prepares a new demo project for the remote ClickHouse at `url`: checks the
 * account, reads the server release, and for a ClickHouse Cloud service looks
 * up its native port and Prometheus endpoint with a Cloud API key. Returns the
 * connection and the `.env` entries the project needs.
 *
 * In a terminal, the account and the API key are asked for. Otherwise they come
 * from `NOEMATA_USERNAME` and `NOEMATA_PASSWORD`, and from
 * `CLICKHOUSE_PROMETHEUS_USERNAME` and `CLICKHOUSE_PROMETHEUS_PASSWORD` in the
 * environment. Without an API key, the project collects no server metrics.
 */
export async function setUpRemoteClickHouse(
  url: string,
  options: { dir: string; interactive: boolean; signal: AbortSignal },
): Promise<{ remote: DemoRemoteClickHouse; env: Record<string, string> }> {
  const server = parseServerURL(url);
  const cloud = isClickHouseCloudHost(server.hostname)
    ? await lookUpCloudService(server.hostname, options)
    : null;
  const nativePort =
    cloud?.service?.nativePort ??
    (server.protocol === 'https:' ? DEFAULT_NATIVE_PORT.https : DEFAULT_NATIVE_PORT.http);
  const db: ProjectClickHouseConfig = {
    clickhouse: { external: { hosts: server.origin, native_port: nativePort } },
  };

  const accountEntries = options.interactive
    ? await runClickHouseAccountStep(path.join(options.dir, ENV_FILE_NAME), db, {
        requireUsername: false,
        portOffset: 0,
      })
    : await environmentAccount(db, options.signal);
  const auth = {
    username: accountEntries[NOEMATA_USERNAME]!,
    password: accountEntries[NOEMATA_PASSWORD]!,
  };

  const detection = await detectClickHouseCompatibility(db, 0, auth, options.signal);
  if ('unreachable' in detection) {
    clack.log.warn(
      `Cannot read the ClickHouse version (${detection.unreachable.reason}). integrations.installed.clickhouse.compatibility stays unset.`,
    );
  }

  return {
    remote: {
      hosts: server.origin,
      nativePort,
      prometheus: cloud?.service ? cloudPrometheusEndpoint(cloud.service) : null,
      compatibility: 'detected' in detection ? detection.detected.version : null,
    },
    env: {
      ...accountEntries,
      ...(cloud?.service
        ? {
            [PROMETHEUS_USERNAME]: cloud.apiKey.username,
            [PROMETHEUS_PASSWORD]: cloud.apiKey.password,
          }
        : {}),
    },
  };
}

/** Parses `--clickhouse-url`, using the ClickHouse Cloud HTTPS port when a Cloud URL has none. */
function parseServerURL(url: string): URL {
  let server: URL;
  try {
    server = new URL(url);
  } catch {
    return exitWith(
      `--clickhouse-url ${url} is not a URL. Pass the HTTP(S) URL of the server, such as https://abc123.eu-west-1.aws.clickhouse.cloud:8443.`,
    );
  }
  if (server.protocol !== 'https:' && server.protocol !== 'http:') {
    return exitWith(`--clickhouse-url ${url} must be an http:// or https:// URL.`);
  }
  if (
    server.port === '' &&
    server.protocol === 'https:' &&
    isClickHouseCloudHost(server.hostname)
  ) {
    server.port = CLOUD_HTTPS_PORT;
  }
  return server;
}

/** Reads the account from the environment and checks it against `db`. */
async function environmentAccount(
  db: ProjectClickHouseConfig,
  signal: AbortSignal,
): Promise<Record<string, string>> {
  const username = process.env[NOEMATA_USERNAME];
  if (username === undefined) {
    return exitWith(
      `Set ${NOEMATA_USERNAME} and ${NOEMATA_PASSWORD} to the ClickHouse account, or run \`noemata demo start --clickhouse-url\` in a terminal.`,
    );
  }
  const auth = { username, password: process.env[NOEMATA_PASSWORD] ?? '' };
  await assertClickHouseAccountAccepted(db, 0, auth, signal);
  return accountEnv(auth);
}

/**
 * Asks for, or reads from the environment, a ClickHouse Cloud API key and finds
 * the service on `host`. Returns `null` without an API key; the service is
 * `null` when the key cannot read one on `host`.
 */
async function lookUpCloudService(
  host: string,
  options: { interactive: boolean; signal: AbortSignal },
): Promise<{
  apiKey: { username: string; password: string };
  service: CloudService | null;
} | null> {
  const apiKey = options.interactive
    ? await promptAPIKey()
    : process.env[PROMETHEUS_USERNAME] === undefined
      ? null
      : {
          username: process.env[PROMETHEUS_USERNAME],
          password: process.env[PROMETHEUS_PASSWORD] ?? '',
        };
  if (apiKey === null) {
    clack.log.info(
      'Without a ClickHouse Cloud API key, the demo collects no ClickHouse server metrics.',
    );
    return null;
  }
  const service = await findCloudService(host, apiKey, options.signal);
  if (service === null) {
    clack.log.warn(
      `The API key cannot read a ClickHouse Cloud service on ${host}. The demo collects no ClickHouse server metrics.`,
    );
  }
  return { apiKey, service };
}

async function promptAPIKey(): Promise<{ username: string; password: string } | null> {
  clack.log.info(
    'ClickHouse Cloud publishes server metrics through its API. An API key with read access lets the demo collect them and look up the service.',
  );
  const id = answerOrExit(
    await clack.text({
      message: 'ClickHouse Cloud API key ID (written to .env; leave empty to skip)',
      placeholder: 'skip',
    }),
  ).trim();
  if (id === '') {
    return null;
  }
  const secret = answerOrExit(
    await clack.password({ message: 'API key secret (written to .env)' }),
  );
  return { username: id, password: secret };
}

function exitWith(message: string): never {
  clack.log.error(message);
  throw new GracefulExitError(1);
}
