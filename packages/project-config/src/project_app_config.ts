import type { AuthenticationConfig } from '@noemata/app-config/config/api/authentication_config.ts';
import type { SessionConfig } from '@noemata/app-config/config/api/session_config.ts';
import type { ServerConfig } from '@noemata/app-config/config/api/server_config.ts';
import type { SingleTenantAppConfig } from '@noemata/app-config/config/app/single_tenant_config.ts';
import type { DBConnectionConfig } from '@noemata/app-config/config/db/db_config.ts';
import type { TelemetryConfig } from '@noemata/telemetry';
import type { ResolvedProjectConfig } from './resolved_project_config.ts';
import { RuntimeConfigError } from './runtime_config_errors.ts';

/** Host-owned inputs; mapping configuration does not create identity or certificate files. */
export interface ProjectAppConfigContext {
  /** Null while service preparation has not assigned an installation identity. */
  instanceId: string | null;
  serviceVersion: string;
  /** Null when the host has no build identifier. */
  buildID: string | null;
  /** Absolute directory for local coordination. */
  coordinationDir: string;
  /** Null when no certificate paths have been selected; required for a local TLS app. */
  tlsFiles: { cert_path: string; key_path: string } | null;
}

/** Project-derived application layer, before defaults, credentials, and host overrides. */
export type ProjectAppConfigLayer = Pick<
  SingleTenantAppConfig,
  'instance_id' | 'deployment' | 'data' | 'fs' | 'coordination' | 'multi_tenancy'
> &
  Partial<Pick<SingleTenantAppConfig, 'agents' | 'workflows' | 'workers'>> & {
    db: {
      clickhouse: DBConnectionConfig['clickhouse'];
    };
    api: {
      /** Omitted when unset in the project so the server can choose by listen address. */
      authentication?: AuthenticationConfig;
      session?: Partial<SessionConfig>;
      server: Partial<ServerConfig>;
    };
    telemetry: TelemetryConfig;
  };

/** Maps resolved project settings into the shared API-server/scheduler configuration vocabulary. */
export function projectAppConfig(
  project: ResolvedProjectConfig,
  context: ProjectAppConfigContext,
): ProjectAppConfigLayer {
  const config = project.configuration;
  const clickhouse = config.db.clickhouse;
  const db = 'binary' in clickhouse ? clickhouse.binary : clickhouse.external;
  const app = config.app;
  let server: Partial<ServerConfig> = { enabled: false };
  if ('local' in app) {
    let tls: ServerConfig['tls'] = 'none';
    if (app.local.tls !== 'none') {
      if (context.tlsFiles === null) {
        throw new RuntimeConfigError(
          'app.local.tls',
          'Select certificate and key paths before resolving application configuration.',
        );
      }
      tls = { file: context.tlsFiles };
    }
    server = {
      enabled: true,
      port: app.local.port,
      tls,
    };
  }
  const telemetry: TelemetryConfig = {
    ...config.telemetry,
    service_version: context.serviceVersion,
    ...(context.buildID !== null ? { build_id: context.buildID } : {}),
  };
  if (telemetry.collector?.hosts === undefined && project.endpoints.collector !== null) {
    telemetry.collector = { ...telemetry.collector, hosts: project.endpoints.collector };
  }
  return {
    instance_id: context.instanceId,
    multi_tenancy: { enabled: false },
    deployment: config.deployment,
    data: { dir: project.paths.state_dir },
    db: {
      clickhouse: {
        hosts: project.endpoints.clickhouse,
        default_database: db.default_database,
        ...(db.request_timeout !== undefined ? { request_timeout: db.request_timeout } : {}),
        ...(db.readonly !== undefined ? { readonly: db.readonly } : {}),
        ...(db.cluster !== undefined ? { cluster: db.cluster } : {}),
        ...(db.query_settings !== undefined ? { query_settings: db.query_settings } : {}),
        ...(db.compression !== undefined ? { compression: db.compression } : {}),
        ...(db.max_server_connections !== undefined
          ? { max_server_connections: db.max_server_connections }
          : {}),
        ...(db.max_client_connections !== undefined
          ? { max_client_connections: db.max_client_connections }
          : {}),
      },
    },
    fs: config.fs,
    coordination:
      config.coordination ??
      ('binary' in clickhouse && 'remote' in config.fs
        ? { clickhouse_keeper: {} }
        : { local: { path: context.coordinationDir } }),
    api: {
      ...(config.api?.authentication !== undefined
        ? { authentication: config.api.authentication }
        : {}),
      ...(config.api?.session ? { session: config.api.session } : {}),
      server,
    },
    telemetry,
    ...(config.agents ? { agents: config.agents } : {}),
    ...(config.workflows ? { workflows: config.workflows } : {}),
    ...(config.workers ? { workers: config.workers } : {}),
  };
}
