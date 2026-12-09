import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import { parseManifest } from '@noemata/demo/manifests.ts';
import type { Project } from '@noemata/project-config/project_config.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { DEFAULT_CLICKHOUSE_ACCOUNT } from '../init/env/account_credentials.ts';
import { NOEMATA_PASSWORD, NOEMATA_USERNAME } from '../project/current_user.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { DemoClickHouseQueryError, InvalidDemoConfigError } from './demo_errors.ts';
import type { RemoteClickHouseTarget } from './remote_manifests.ts';

/** The HTTP address, database, and account the CLI uses to query the demo's ClickHouse. */
export interface DemoClickHouseEndpoint {
  /** HTTP(S) URL of the server, such as `http://127.0.0.1:18123`. */
  readonly url: string;
  /** The database that holds the telemetry tables. */
  readonly database: string;
  readonly auth: BasicAuth;
}

/** The database that holds the telemetry tables of an in-cluster ClickHouse. */
const IN_CLUSTER_DATABASE = 'default';

/** Returns the endpoint for the ClickHouse HTTP port published by the cluster. */
export function inClusterEndpoint(httpPort: number): DemoClickHouseEndpoint {
  return {
    url: `http://127.0.0.1:${httpPort}`,
    database: IN_CLUSTER_DATABASE,
    auth: DEFAULT_CLICKHOUSE_ACCOUNT,
  };
}

/** The remote ClickHouse endpoint used by the CLI and the collectors. */
export interface RemoteClickHouse {
  readonly endpoint: DemoClickHouseEndpoint;
  readonly target: RemoteClickHouseTarget;
}

/**
 * Returns the remote ClickHouse endpoint and collector target from
 * `db.clickhouse.external`, using the account in `.env`.
 */
export async function remoteClickHouseOf(project: Project): Promise<RemoteClickHouse> {
  const clickhouse = project.config.db?.clickhouse;
  const external =
    clickhouse !== undefined && 'external' in clickhouse ? clickhouse.external : null;
  if (
    external === null ||
    external.hosts === undefined ||
    external.native_port === undefined ||
    external.default_database === undefined
  ) {
    throw new InvalidDemoConfigError(
      getProjectPaths(project).projectFile,
      '`db.clickhouse.external` needs `hosts`, `native_port`, and `default_database`, which `noemata demo start --clickhouse-url` sets.',
    );
  }
  const env = await readEnvFile(getProjectPaths(project).envFile);
  const auth = {
    username: env[NOEMATA_USERNAME] ?? DEFAULT_CLICKHOUSE_ACCOUNT.username,
    password: env[NOEMATA_PASSWORD] ?? DEFAULT_CLICKHOUSE_ACCOUNT.password,
  };
  const url = new URL(external.hosts);
  return {
    endpoint: { url: url.origin, database: external.default_database, auth },
    target: {
      host: url.hostname,
      nativePort: external.native_port,
      secure: url.protocol === 'https:',
      database: external.default_database,
      auth,
    },
  };
}

/**
 * Runs `sql` against `endpoint` with its database as the session default and
 * returns the response body. Throws {@link DemoClickHouseQueryError} when
 * ClickHouse answers with an error.
 */
export async function queryDemoClickHouse(
  endpoint: DemoClickHouseEndpoint,
  sql: string,
  signal: AbortSignal,
): Promise<string> {
  const url = new URL(endpoint.url);
  url.searchParams.set('database', endpoint.database);
  const response = await fetch(url, {
    method: 'POST',
    body: sql,
    headers: {
      'X-ClickHouse-User': endpoint.auth.username,
      'X-ClickHouse-Key': endpoint.auth.password,
    },
    signal,
  });
  const body = await response.text();
  if (!response.ok) {
    throw new DemoClickHouseQueryError(endpoint.url, body);
  }
  return body;
}

/** The ConfigMap and XML file in the platform manifest that define the span-copy view. */
const SPAN_COPY_SOURCE = { configMap: 'clickhouse-config', file: 'opentelemetry.xml' } as const;

/** The view name in {@link SPAN_COPY_SOURCE}, and the table it writes to. */
const SPAN_COPY_NAMES = {
  view: 'system.span_log_to_otel_traces',
  table: 'default.otel_traces',
} as const;

/**
 * Returns the statements that recreate the in-cluster ClickHouse's span-copy
 * view in `database`: the view copies `system.opentelemetry_span_log` into
 * `otel_traces`. The SELECT comes from the `clickhouse-config` ConfigMap of
 * the platform manifest, which runs it as a startup script.
 */
export function spanCopyViewStatements(platformManifest: string, database: string): string[] {
  const config = parseManifest(platformManifest).find(
    (object) => object.kind === 'ConfigMap' && object.metadata.name === SPAN_COPY_SOURCE.configMap,
  ) as { data?: Record<string, string> } | undefined;
  const xml = config?.data?.[SPAN_COPY_SOURCE.file];
  const create = xml?.match(/<query>\s*(CREATE MATERIALIZED VIEW[\s\S]*?)\s*<\/query>/)?.[1];
  if (create === undefined || !create.includes(SPAN_COPY_NAMES.view)) {
    throw new Error(
      `The platform manifest has no ${SPAN_COPY_NAMES.view} view in ${SPAN_COPY_SOURCE.configMap}.`,
    );
  }
  const view = `\`${database}\`.span_log_to_otel_traces`;
  return [
    `DROP VIEW IF EXISTS ${view}`,
    unescapeXml(create)
      .replace(SPAN_COPY_NAMES.view, view)
      .replace(SPAN_COPY_NAMES.table, `\`${database}\`.otel_traces`),
  ];
}

function unescapeXml(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}
