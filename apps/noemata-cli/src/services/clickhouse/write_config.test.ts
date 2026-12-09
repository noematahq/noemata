import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import { writeClickHouseConfig } from './write_config.ts';

describe('writeClickHouseConfig', () => {
  let root: string;
  let paths: ProjectPaths;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-ch-write-config-'));
    const chDir = path.join(root, 'config', 'clickhouse');
    paths = {
      root,
      clickhouse: {
        configFile: path.join(chDir, 'config.xml'),
        usersFile: path.join(chDir, 'users.xml'),
        configOverridesDir: path.join(chDir, 'config.d'),
        usersOverridesDir: path.join(chDir, 'users.d'),
        managedConfigOverride: path.join(chDir, 'config.d', '00-noemata.xml'),
        managedUsersOverride: path.join(chDir, 'users.d', '00-noemata.xml'),
        overridesFile: path.join(chDir, 'config.d', 'zz-overrides.xml'),
        dataDir: path.join(root, '.data', 'clickhouse', 'data'),
      },
    } as ProjectPaths;
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('writes ClickHouse data paths relative to the project root', async () => {
    const project: ProjectClickHouseConfig = {
      clickhouse: {
        binary: { version: '26.4', http_port: 8123, native_port: 9000 },
      },
    };

    await writeClickHouseConfig(paths, project, { keeper: false, portOffset: 0 });

    const xml = await fsp.readFile(paths.clickhouse.managedConfigOverride, 'utf-8');
    expect(xml).toContain('<path>.data/clickhouse/data/</path>');
    expect(xml).toContain('<tmp_path>.data/clickhouse/data/tmp/</tmp_path>');
    expect(xml).toContain('<user_files_path>.data/clickhouse/data/user_files/</user_files_path>');
    expect(xml).toContain(
      '<format_schema_path>.data/clickhouse/data/format_schemas/</format_schema_path>',
    );
    expect(xml).not.toContain(root);
  });

  it('serves Prometheus metrics on the configured loopback port', async () => {
    await writeClickHouseConfig(
      paths,
      { clickhouse: { binary: { prometheus_port: 9555 } } },
      { keeper: false, portOffset: 0 },
    );
    const xml = await fsp.readFile(paths.clickhouse.managedConfigOverride, 'utf-8');
    expect({
      listenHost: xml.match(/<listen_host>(.*?)<\/listen_host>/)?.[1],
      metrics: xml.match(/<prometheus>([\s\S]*?)<\/prometheus>/)?.[1]?.trim(),
    }).toEqual({
      listenHost: '127.0.0.1',
      metrics:
        '<port>9555</port>\n    <endpoint>/metrics</endpoint>\n    <metrics>true</metrics>\n    <events>true</events>\n    <asynchronous_metrics>true</asynchronous_metrics>',
    });
  });

  it('grants the `default` user every privilege except the SOURCES table functions other than REMOTE', async () => {
    await writeClickHouseConfig(
      paths,
      { clickhouse: { binary: {} } },
      { keeper: false, portOffset: 0 },
    );
    const users = await fsp.readFile(paths.clickhouse.usersFile, 'utf-8');
    expect({
      grants: [...users.matchAll(/<query>(.*)<\/query>/g)].map((match) => match[1]),
      accessManagement: users.includes('access_management'),
    }).toEqual({
      grants: ['GRANT ALL ON *.*', 'REVOKE SOURCES ON *.*', 'GRANT REMOTE ON *.*'],
      accessManagement: false,
    });
  });

  it('defines the `default` cluster with this server as its one replica', async () => {
    await writeClickHouseConfig(
      paths,
      { clickhouse: { binary: { native_port: 9123 } } },
      { keeper: false, portOffset: 0 },
    );
    const xml = await fsp.readFile(paths.clickhouse.managedConfigOverride, 'utf-8');
    expect(xml.match(/<remote_servers>[\s\S]*?<\/remote_servers>/)?.[0]).toBe(
      [
        '<remote_servers>',
        '    <default>',
        '      <shard>',
        '        <replica>',
        '          <host>127.0.0.1</host>',
        '          <port>9123</port>',
        '          <user>default</user>',
        '          <password from_env="NOEMATA_INSTANCE_IDENTITY_PASSWORD"/>',
        '        </replica>',
        '      </shard>',
        '    </default>',
        '  </remote_servers>',
      ].join('\n'),
    );
  });

  it("reads the `default` user's password from the instance identity variable", async () => {
    await writeClickHouseConfig(
      paths,
      { clickhouse: { binary: {} } },
      { keeper: false, portOffset: 0 },
    );

    expect(await fsp.readFile(paths.clickhouse.usersFile, 'utf-8')).toContain(
      '<password from_env="NOEMATA_INSTANCE_IDENTITY_PASSWORD"/>',
    );
  });

  it('enables the system.*_log tables the dashboards read', async () => {
    const project: ProjectClickHouseConfig = {
      clickhouse: { binary: { version: '26.4' } },
    };

    await writeClickHouseConfig(paths, project, { keeper: false, portOffset: 0 });

    const xml = await fsp.readFile(paths.clickhouse.managedConfigOverride, 'utf-8');
    for (const table of [
      'query_log',
      'metric_log',
      'asynchronous_metric_log',
      'part_log',
      'error_log',
      'opentelemetry_span_log',
      'query_views_log',
      'asynchronous_insert_log',
      'crash_log',
    ]) {
      expect(xml).toContain(`<${table}>`);
      expect(xml).toContain(`<table>${table}</table>`);
    }
    // metric_log / error_log sample on a timer; the event-driven logs do not.
    expect(xml).toContain('<collect_interval_milliseconds>1000</collect_interval_milliseconds>');
    expect(xml).toContain('<ttl>event_date + INTERVAL 7 DAY DELETE</ttl>');
    expect(xml).toContain('<ttl>finish_date + INTERVAL 7 DAY DELETE</ttl>');
    // Prepare system log tables at startup so `crash_log` exists before a crash.
    expect(xml).toContain(
      '<prepare_system_log_tables_on_startup>true</prepare_system_log_tables_on_startup>',
    );
    // Never hand-write an engine/ORDER BY: the column set differs per table and
    // a stale ORDER BY makes table creation fail silently on every flush.
    expect(xml).not.toContain('<engine>');
    expect(xml).not.toMatch(/ORDER BY/i);
  });

  it('enables single-node embedded Keeper with resolved ports and the KeeperMap root', async () => {
    const project: ProjectClickHouseConfig = {
      clickhouse: {
        binary: { version: '26.7', keeper_port: 9581, keeper_raft_port: 9650 },
      },
    };

    await writeClickHouseConfig(paths, project, { keeper: true, portOffset: 0 });

    const xml = await fsp.readFile(paths.clickhouse.managedConfigOverride, 'utf-8');
    expect(xml).toContain('<tcp_port>9581</tcp_port>');
    expect(xml).toContain('<port>9650</port>');
    // The server's own ZooKeeper client points at the embedded Keeper.
    expect(xml).toContain('<zookeeper>');
    expect(xml).toContain('<port>9581</port>');
    // KeeperMap tables are refused without this root.
    expect(xml).toContain('<keeper_map_path_prefix>/keeper_map</keeper_map_path_prefix>');
    // Storage lives under the project-relative data dir, like every other path.
    expect(xml).toContain(
      '<log_storage_path>.data/clickhouse/data/coordination/log</log_storage_path>',
    );
    expect(xml).toContain(
      '<snapshot_storage_path>.data/clickhouse/data/coordination/snapshots</snapshot_storage_path>',
    );
    // The Raft log and snapshots are bounded, so coordination traffic cannot
    // fill the data volume.
    expect(xml).toContain('<snapshots_to_keep>3</snapshots_to_keep>');
    expect(xml).toContain('<reserved_log_items>10000</reserved_log_items>');
  });

  it('runs no Keeper without the keeper option', async () => {
    const project: ProjectClickHouseConfig = { clickhouse: { binary: { version: '26.7' } } };

    await writeClickHouseConfig(paths, project, { keeper: false, portOffset: 0 });

    const xml = await fsp.readFile(paths.clickhouse.managedConfigOverride, 'utf-8');
    expect(xml).not.toContain('<keeper_server>');
    expect(xml).not.toContain('<zookeeper>');
    expect(xml).not.toContain('<keeper_map_path_prefix>');
  });

  it('skips writing the managed config when ClickHouse is configured as external', async () => {
    const project: ProjectClickHouseConfig = {
      clickhouse: {
        external: { hosts: 'https://ch.example:8443' },
      },
    };

    await writeClickHouseConfig(paths, project, { keeper: false, portOffset: 0 });

    await expect(fsp.stat(paths.clickhouse.managedConfigOverride)).rejects.toThrow();
  });
});
