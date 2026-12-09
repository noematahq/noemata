import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DBServiceGroup, DBServiceResources } from '@noemata/dev-cli/services/types.ts';
import { ensureContainerHealthy } from '@noemata/dev-cli/services/utils/ensure_container_healthy.ts';
import { EnvFile } from '@noemata/dev-cli/services/utils/env_file.ts';
import { ensureAllStarted } from '@noemata/dev-cli/services/utils/ensure_all_started.ts';
import { ensureAllStopped } from '@noemata/dev-cli/services/utils/ensure_all_stopped.ts';
import { destroyContainers } from '@noemata/dev-cli/services/utils/destroy_containers.ts';

const cwd = path.dirname(fileURLToPath(import.meta.url));
const composeFile = path.resolve(cwd, 'docker-compose.yml');

interface ClickhouseServiceGroupPorts {
  clickhouseHttp?: number;
  clickhouseNative?: number;
  collector?: [grpc: number, http: number];
}

interface ClickhouseServiceGroupOptions {
  /**
   * Namespace prefix for container and volume names.
   * Defaults to 'noemata'.
   * Use a different namespace to run multiple isolated instances (e.g., 'noemata-test' for testing).
   */
  namespace?: string;
  ports?: ClickhouseServiceGroupPorts;
}

interface ResolvedConfig {
  namespace: string;
  ports: {
    clickhouseHttp: number;
    clickhouseNative: number;
    collector: [grpc: number, http: number];
  };
}

export class ClickhouseServiceGroup implements DBServiceGroup {
  private resources: DBServiceResources;
  private config: ResolvedConfig;

  private envFile: EnvFile;

  constructor(resources: DBServiceResources, options?: ClickhouseServiceGroupOptions) {
    this.resources = resources;
    this.config = {
      namespace: options?.namespace ?? 'noemata',
      ports: {
        clickhouseHttp: options?.ports?.clickhouseHttp ?? 8123,
        clickhouseNative: options?.ports?.clickhouseNative ?? 9000,
        collector: options?.ports?.collector ?? [4317, 4318],
      },
    };

    this.envFile = EnvFile.from(cwd, {
      // Use namespace as project name to avoid volume ownership warnings
      COMPOSE_PROJECT_NAME: this.config.namespace,
      CONTAINER_PREFIX: this.config.namespace,
      CLICKHOUSE_HTTP_HOST_PORT: String(this.config.ports.clickhouseHttp),
      CLICKHOUSE_NATIVE_HOST_PORT: String(this.config.ports.clickhouseNative),
      OTEL_GRPC_HOST_PORT: String(this.config.ports.collector[0]),
      OTEL_HTTP_HOST_PORT: String(this.config.ports.collector[1]),
    });
  }

  private get clickhouseContainerName(): string {
    return `${this.config.namespace}-clickhouse`;
  }

  async start() {
    await ensureContainerHealthy({
      composeFile,
      service: 'clickhouse',
      container: this.clickhouseContainerName,
      cwd,
    });

    this.resources.logger.info(`Started ClickHouse container`);

    await ensureAllStarted({
      composeFile,
      cwd,
    });

    this.resources.logger.info(`✅ All services up and running`);
  }

  async stop() {
    await ensureAllStopped({
      composeFile,
      cwd,
    });
  }

  async restart() {
    await ensureAllStopped({
      composeFile,
      cwd,
    });

    await ensureAllStarted({
      composeFile,
      cwd,
    });
  }

  async destroy() {
    await destroyContainers({
      composeFile,
      cwd,
      logger: this.resources.logger,
    });
  }
}
