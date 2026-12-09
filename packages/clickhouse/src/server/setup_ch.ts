import { createClient } from '@clickhouse/client';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { isChDBEngine } from '../shared/testing/test_engine.ts';
import {
  CLICKHOUSE_HTTP_TEST_PORT,
  CLICKHOUSE_NATIVE_TEST_PORT,
  COLLECTOR_GRPC_PORT,
  COLLECTOR_HTTP_PORT,
} from '../shared/test_ports.ts';
import { ClickhouseServiceGroup } from './dev-cli/clickhouse_services.ts';

const logger = new ServerLoggerProvider().get();

const dockerOptions = {
  namespace: 'noemata-test-clickhouse',
  ports: {
    clickhouseHttp: CLICKHOUSE_HTTP_TEST_PORT,
    clickhouseNative: CLICKHOUSE_NATIVE_TEST_PORT,
    collector: [COLLECTOR_GRPC_PORT, COLLECTOR_HTTP_PORT] as [number, number],
  },
};

async function waitForClickhouse(): Promise<void> {
  const client = createClient({
    url: `http://localhost:${CLICKHOUSE_HTTP_TEST_PORT}`,
  });

  const maxRetries = 30;
  const retryDelay = 1000;

  try {
    for (let i = 0; i < maxRetries; i++) {
      try {
        const ping = await client.ping({ select: true });
        if (ping.success) {
          logger.info('ClickHouse ready');
          return;
        }
      } catch {
        if (i === maxRetries - 1) {
          throw new Error(`ClickHouse not ready after ${maxRetries} retries`);
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelay));
      }
    }
  } finally {
    await client.close();
  }
}

export async function setup() {
  if (isChDBEngine()) {
    logger.info('Using chDB (in-process) for integration tests');
    return;
  }
  const group = new ClickhouseServiceGroup({ logger }, dockerOptions);
  await group.destroy();
  await group.start();
  await waitForClickhouse();
}

export async function teardown() {
  if (isChDBEngine()) {
    // chDB sessions live in vitest worker processes. This hook is called
    // by the main process, so there is nothing to clean up here.
    return;
  }
  await new ClickhouseServiceGroup({ logger }, dockerOptions).destroy();
}
