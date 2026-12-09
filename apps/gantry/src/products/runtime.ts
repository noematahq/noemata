import path from 'node:path';
import type { GantryClickHouseConfig } from '../config/gantry_config.ts';
import type { ClickHouseTarget } from './product.ts';

/** Resolve where products reach ClickHouse from the gantry config. */
export function resolveClickHouseTarget(clickhouse: GantryClickHouseConfig): ClickHouseTarget {
  const { external } = clickhouse;
  const url = new URL(external.hosts);
  return {
    host: url.hostname,
    httpPort: Number(url.port) || 8123,
    nativePort: external.native_port ?? 9000,
    database: external.database,
    authentication: external.authentication ?? 'none',
  };
}

/** Per-product scratch dir under `<configDir>/.gantry/`. */
export function runtimeDir(configPath: string, product: string): string {
  return path.join(path.dirname(configPath), '.gantry', product);
}
