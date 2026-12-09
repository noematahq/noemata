import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { randomUUID } from 'node:crypto';

const exec = promisify(execFile);

/** Disposable three-voter Keeper ensemble; only its generated container names are stopped. */
export class KeeperFailoverCluster {
  readonly name = `noemata-failover-${randomUUID().slice(0, 8)}`;
  readonly keepers = [1, 2, 3].map((id) => `${this.name}-keeper-${id}`);
  readonly server = `${this.name}-server`;
  private root: string | null = null;

  async docker(...args: string[]): Promise<string> {
    return (await exec('docker', args, { timeout: 60_000 })).stdout.trim();
  }

  async start(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'noemata-keeper-failover-'));
    this.root = root;
    await this.docker('network', 'create', this.name);
    const image = parseEnv(
      await readFile(new URL('../../dev-cli/.env', import.meta.url), 'utf8'),
    ).CLICKHOUSE_IMAGE;
    if (!image) {
      throw new Error('Missing integration ClickHouse image pin');
    }
    const raft = this.keepers
      .map(
        (host, index) =>
          `<server><id>${index + 1}</id><hostname>${host}</hostname><port>9234</port></server>`,
      )
      .join('');
    await Promise.all(
      this.keepers.map(async (name, index) => {
        const config = join(root, `keeper-${index + 1}.xml`);
        await writeFile(
          config,
          `<clickhouse><logger><level>warning</level><console>true</console></logger><listen_host>0.0.0.0</listen_host><keeper_server><tcp_port>9181</tcp_port><server_id>${index + 1}</server_id><log_storage_path>/var/lib/clickhouse/coordination/log</log_storage_path><snapshot_storage_path>/var/lib/clickhouse/coordination/snapshots</snapshot_storage_path><four_letter_word_white_list>ruok,mntr</four_letter_word_white_list><coordination_settings><operation_timeout_ms>2000</operation_timeout_ms><session_timeout_ms>6000</session_timeout_ms><min_session_timeout_ms>1000</min_session_timeout_ms><raft_logs_level>warning</raft_logs_level></coordination_settings><raft_configuration>${raft}</raft_configuration></keeper_server></clickhouse>`,
        );
        await this.docker(
          'run',
          '-d',
          '--name',
          name,
          '--network',
          this.name,
          '--entrypoint',
          '/usr/bin/clickhouse',
          '-v',
          `${config}:/keeper.xml:ro`,
          image,
          'keeper',
          '--config-file=/keeper.xml',
        );
      }),
    );
    const config = join(this.root, 'server.xml');
    const nodes = this.keepers
      .map((host) => `<node><host>${host}</host><port>9181</port></node>`)
      .join('');
    await writeFile(
      config,
      `<clickhouse><zookeeper>${nodes}<operation_timeout_ms>2000</operation_timeout_ms><session_timeout_ms>6000</session_timeout_ms></zookeeper><keeper_map_path_prefix>/keeper_map</keeper_map_path_prefix></clickhouse>`,
    );
    await this.docker(
      'run',
      '-d',
      '--name',
      this.server,
      '--network',
      this.name,
      '-p',
      '127.0.0.1::8123',
      '-e',
      'CLICKHOUSE_SKIP_USER_SETUP=1',
      '-v',
      `${config}:/etc/clickhouse-server/config.d/keeper.xml:ro`,
      image,
    );
    const address = await this.docker('port', this.server, '8123/tcp');
    return `http://${address}`;
  }

  async leader(): Promise<string> {
    const roles = await Promise.all(
      this.keepers.map(async (name) => ({
        name,
        text: await this.docker('exec', name, 'sh', '-c', 'printf mntr | nc -w 2 127.0.0.1 9181'),
      })),
    );
    const leader = roles.find(({ text }) => /zk_server_state\s+leader/.test(text));
    if (!leader) {
      throw new Error(`Keeper has no leader: ${JSON.stringify(roles)}`);
    }
    return leader.name;
  }

  async dispose(): Promise<void> {
    await Promise.allSettled(
      [...this.keepers, this.server].map((name) => this.docker('rm', '-f', '-v', name)),
    );
    await this.docker('network', 'rm', this.name);
    if (this.root) {
      await rm(this.root, { recursive: true, force: true });
    }
  }
}
