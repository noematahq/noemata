import { describe, expect, it } from 'vitest';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import {
  deriveClickHouseConnection,
  deriveCollectorDatabase,
  deriveClickHouseQuerySettings,
  deriveClickHouseRequestTimeout,
} from './derive_clickhouse_db.ts';

describe('deriveClickHouseRequestTimeout', () => {
  it('reads the configured value on the external variant', () => {
    const config: ProjectClickHouseConfig = {
      clickhouse: { external: { hosts: 'http://ch:8123', request_timeout: 120 } },
    };
    expect(deriveClickHouseRequestTimeout(config)).toBe(120);
  });

  it('reads the configured value on the binary variant', () => {
    const config: ProjectClickHouseConfig = {
      clickhouse: { binary: { request_timeout: 30 } },
    };
    expect(deriveClickHouseRequestTimeout(config)).toBe(30);
  });

  it('is undefined when unset, so the runtime applies its own default', () => {
    const config: ProjectClickHouseConfig = {
      clickhouse: { external: { hosts: 'http://ch:8123' } },
    };
    expect(deriveClickHouseRequestTimeout(config)).toBeUndefined();
  });
});

describe('deriveCollectorDatabase', () => {
  const db: ProjectClickHouseConfig = { clickhouse: { binary: { default_database: 'telemetry' } } };

  it('uses the managed collector database when set, and the app database otherwise', () => {
    expect({
      collector: deriveCollectorDatabase(
        { collect: { collector: { binary: { database: 'telemetry_local' } } } },
        db,
      ),
      binary: deriveCollectorDatabase({ collect: { collector: { binary: {} } } }, db),
      external: deriveCollectorDatabase(
        { collect: { collector: { external: { hosts: 'http://collector:4318' } } } },
        db,
      ),
      none: deriveCollectorDatabase({}, db),
    }).toEqual({
      collector: 'telemetry_local',
      binary: 'telemetry',
      external: 'telemetry',
      none: 'telemetry',
    });
  });
});

describe('deriveClickHouseQuerySettings', () => {
  it('reads the configured passthrough map', () => {
    const config: ProjectClickHouseConfig = {
      clickhouse: { external: { hosts: 'http://ch:8123', query_settings: { max_threads: 2 } } },
    };
    expect(deriveClickHouseQuerySettings(config)).toEqual({ max_threads: 2 });
  });

  it('is undefined when unset', () => {
    const config: ProjectClickHouseConfig = { clickhouse: { binary: {} } };
    expect(deriveClickHouseQuerySettings(config)).toBeUndefined();
  });
});

describe('deriveClickHouseConnection', () => {
  it('carries the configured cluster', () => {
    const config: ProjectClickHouseConfig = {
      clickhouse: { external: { hosts: 'http://ch:8123', cluster: false } },
    };
    expect(deriveClickHouseConnection(config, 0)).toMatchObject({ cluster: false });
  });

  it('carries the configured read-only level', () => {
    const config: ProjectClickHouseConfig = {
      clickhouse: { external: { hosts: 'http://ch:8123', readonly: 2 } },
    };
    expect(deriveClickHouseConnection(config, 0)).toMatchObject({ readonly: 2 });
  });

  it('leaves the read-only level unset when the project omits it', () => {
    const config: ProjectClickHouseConfig = {
      clickhouse: { external: { hosts: 'http://ch:8123' } },
    };
    expect(deriveClickHouseConnection(config, 0)).not.toHaveProperty('readonly');
  });
});
