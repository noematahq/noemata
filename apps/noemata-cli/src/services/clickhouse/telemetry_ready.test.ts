import { describe, expect, it, vi } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import type { Project } from '@noemata/project-config/project_config.ts';
import { otelLogsTableProbe, waitForTelemetryTable } from './telemetry_ready.ts';

/** A `fetch` whose recorded calls stay typed as `(url, init)`. */
function fakeFetch(body: string | (() => never), status = 200) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    if (typeof body === 'function') {
      return body();
    }
    return new Response(body, { status });
  });
}

describe('otelLogsTableProbe', () => {
  it('resolves true only when EXISTS TABLE returns 1', async () => {
    const results = await Promise.all(
      ['1\n', '0\n', ''].map((body) => otelLogsTableProbe(fakeFetch(body), 8123, 'noemata')()),
    );
    expect(results).toEqual([true, false, false]);
  });

  it('resolves false when ClickHouse is unreachable or refuses the request', async () => {
    const unreachable = fakeFetch(() => {
      throw new Error('ECONNREFUSED');
    });
    expect([
      await otelLogsTableProbe(unreachable, 8123, 'noemata')(),
      await otelLogsTableProbe(fakeFetch('Authentication failed', 401), 8123, 'noemata')(),
    ]).toEqual([false, false]);
  });

  it('targets the resolved port and the worktree database.otel_logs', async () => {
    const send = fakeFetch('1');
    await otelLogsTableProbe(send, 8223, 'noemata_wt_abc')();
    const url = String(send.mock.calls[0]![0]);
    expect(url).toContain('127.0.0.1:8223');
    expect(decodeURIComponent(url)).toContain('EXISTS TABLE noemata_wt_abc.otel_logs');
  });
});

describe('waitForTelemetryTable', () => {
  /** Runs the wait with a global `fetch` that records any request. */
  async function requests(config: Project['config']): Promise<number> {
    const sent = fakeFetch('1');
    vi.stubGlobal('fetch', sent);
    try {
      await waitForTelemetryTable(
        { name: 'test', dir: '/tmp/test', config, local: {}, worktreeName: null },
        SILENT_LOGGER,
      );
      return sent.mock.calls.length;
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it('connects to nothing for an external ClickHouse or a project without a database', async () => {
    expect({
      external: await requests({ db: { clickhouse: { external: { hosts: 'http://ch:8123' } } } }),
      noDatabase: await requests({}),
    }).toEqual({ external: 0, noDatabase: 0 });
  });
});
