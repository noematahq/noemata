import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { OTLP_PROXY_PATH } from '@noemata/specs/api/otlp/otlp_specs.ts';
import type { TelemetryConfig } from '@noemata/telemetry';
import type { WorkersConfig } from '@noemata/app-config/config/app/workers_config.ts';
import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';
import type { BootstrapData } from '../../shared/bootstrap/bootstrap_data.ts';
import { createPageBootstrap } from './page_bootstrap.ts';
import { bootstrapScript } from './send_page.ts';

/** A request without credentials. */
function anonymousRequest(): IncomingMessage {
  return new IncomingMessage(new Socket());
}

const DEPLOYMENT = { name: 'noemata_wt_scratch' };

/**
 * Returns the bootstrap data of a page without an auth context, and the
 * `<script>` that contains the data. Some assertions check what the page must
 * *not* contain, which the parsed data cannot show.
 */
async function readInjectedBootstrap(
  telemetry: TelemetryConfig,
  options: { otlpProxyEnabled: boolean },
  workers: WorkersConfig = {},
): Promise<{ data: BootstrapData; body: string }> {
  const data = createPageBootstrap({ telemetry, workers, deployment: DEPLOYMENT }, options)(
    anonymousRequest(),
    null,
  );
  return { data, body: bootstrapScript(data) };
}

describe('createPageBootstrap', () => {
  it('rejects a browser pool config no tab can run with', () => {
    expect(() =>
      createPageBootstrap(
        {
          telemetry: {},
          workers: { browser: { kinds: { sql: { min_threads: 12 } } } },
          deployment: DEPLOYMENT,
        },
        { otlpProxyEnabled: false },
      ),
    ).toThrow('workers.browser.kinds.sql.min_threads (12) exceeds max_threads (8)');
  });

  it.each([false, true])(
    'publishes only browser pool settings with global enabled: %s',
    async (enabled) => {
      const { data } = await readInjectedBootstrap(
        {},
        { otlpProxyEnabled: false },
        {
          enabled,
          server: { kinds: { telemetry: { max_old_generation_size_mb: 128 } } },
          browser: { enabled: true, kinds: { sql: { max_threads: 2 } } },
        },
      );
      expect(data.workers).toEqual({ enabled, kinds: { sql: { max_threads: 2 } } });
    },
  );

  it.each([
    [{}, true],
    [{ enabled: true }, true],
    [{ enabled: false }, false],
    [{ browser: { enabled: false } }, false],
    [{ enabled: true, browser: { enabled: false } }, false],
  ])('enables browser workers unless a switch turns them off: %j', async (workers, enabled) => {
    const { data } = await readInjectedBootstrap({}, { otlpProxyEnabled: false }, workers);
    expect(data.workers).toEqual({ enabled, kinds: {} });
  });
  it.each([
    [{}, undefined],
    [{ inline_below_cells: 500 }, 500],
    [{ inline_below_cells: 500, browser: { inline_below_cells: 0 } }, 0],
    [{ server: { inline_below_cells: 500 } }, undefined],
  ])(
    'passes the browser inline threshold when the config sets one: %j',
    async (workers, expected) => {
      const { data } = await readInjectedBootstrap({}, { otlpProxyEnabled: false }, workers);
      expect(data.workers?.inline_below_cells).toBe(expected);
    },
  );

  it('enables browser workers independently of the server switch', async () => {
    const { data } = await readInjectedBootstrap(
      {},
      { otlpProxyEnabled: false },
      {
        enabled: true,
        server: { enabled: false },
        browser: { enabled: true },
      },
    );
    expect(data.workers).toEqual({ enabled: true, kinds: {} });
  });
  it('points the browser at the proxy when the proxy is enabled', async () => {
    const { data } = await readInjectedBootstrap(
      { collector: { hosts: 'http://127.0.0.1:4318' } },
      { otlpProxyEnabled: true },
    );

    expect(data.telemetry?.collector?.hosts).toBe(OTLP_PROXY_PATH);
  });

  it('leaves the collector address out of the page', async () => {
    const { body } = await readInjectedBootstrap(
      { collector: { hosts: 'http://collector.internal:4318' } },
      { otlpProxyEnabled: true },
    );

    expect(body).not.toContain('collector.internal');
  });

  it('keeps a collector configured under `telemetry.browser`', async () => {
    // A deployment configures a browser collector to let the browser send to
    // that collector directly.
    const { data } = await readInjectedBootstrap(
      {
        collector: { hosts: 'http://server-side:4318' },
        browser: { collector: { hosts: 'http://browser-specific:4318' } },
      },
      { otlpProxyEnabled: true },
    );

    expect(data.telemetry?.collector?.hosts).toBe('http://browser-specific:4318');
  });

  it('leaves the configured collector in place when the proxy is off', async () => {
    const { data } = await readInjectedBootstrap(
      { collector: { hosts: 'http://127.0.0.1:4318' } },
      { otlpProxyEnabled: false },
    );

    expect(data.telemetry?.collector?.hosts).toBe('http://127.0.0.1:4318');
  });

  it('names the deployment on the browser resource unless the config sets the attribute', async () => {
    const [plain, configured] = await Promise.all([
      readInjectedBootstrap({}, { otlpProxyEnabled: false }),
      readInjectedBootstrap(
        { attributes: { 'noemata.deployment.name': 'configured' } },
        { otlpProxyEnabled: false },
      ),
    ]);
    expect([plain.data.telemetry?.attributes, configured.data.telemetry?.attributes]).toEqual([
      { 'noemata.deployment.name': 'noemata_wt_scratch' },
      { 'noemata.deployment.name': 'configured' },
    ]);
  });

  it('preserves the rest of the browser telemetry config', async () => {
    const { data } = await readInjectedBootstrap(
      {
        collector: { hosts: 'http://127.0.0.1:4318' },
        metrics: { export_interval_millis: 5_000 },
        browser: { tracing: { enabled: false } },
      },
      { otlpProxyEnabled: true },
    );

    expect(data.telemetry?.metrics?.export_interval_millis).toBe(5_000);
    // The `browser` overrides are merged in, and the `browser` key is removed.
    expect(data.telemetry?.tracing?.enabled).toBe(false);
    expect(data.telemetry?.browser).toBeUndefined();
  });
});

describe('the auth context of a page', () => {
  const CONTEXT: AuthContextResponse = {
    authenticated: true,
    methods: { basic: true },
    deployment: { clickhouse: { database: 'noemata', readonly: 1, cluster: 'default' } },
    file_cache: { scope: 'jane' },
    file_layers: [],
    user: { username: 'jane' },
  };

  const pageBootstrap = createPageBootstrap(
    { telemetry: {}, workers: {}, deployment: DEPLOYMENT },
    { otlpProxyEnabled: false },
  );

  it("includes the page route's auth context and the user id derived from it", () => {
    const served = pageBootstrap(anonymousRequest(), CONTEXT);
    const bare = pageBootstrap(anonymousRequest(), null);
    expect({
      served: { context: served.auth_context, userId: served.user_id !== undefined },
      bare: { context: bare.auth_context, userId: bare.user_id },
    }).toEqual({
      served: { context: CONTEXT, userId: true },
      bare: { context: undefined, userId: undefined },
    });
  });
});
