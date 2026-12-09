/**
 * Helpers for running corpus checks against the pinned ClickHouse version.
 * Use a local container for these checks:
 *
 *   docker run -d --name noemata-clickhouse-sql-oracle -p 127.0.0.1:18123:8123 \
 *     -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:26.8-alpine
 *
 * @module
 */

import { CLICKHOUSE_VERSION } from './pin.ts';

export interface Oracle {
  url: string;
  /** Runs a query with a base64 JSON payload and parses `JSONCompactEachRow` results. */
  rows<T>(sql: string, payload: unknown): Promise<T[] | null>;
}

/** The oracle named by `--url`, `CLICKHOUSE_URL`, or the default port. */
function oracleUrl(): string {
  const index = process.argv.indexOf('--url');
  if (index >= 0 && process.argv[index + 1] !== undefined) {
    return process.argv[index + 1]!;
  }
  return process.env['CLICKHOUSE_URL'] ?? 'http://localhost:18123';
}

/** Connects to the server and throws if its version differs from the artifacts. */
export async function connectOracle(): Promise<Oracle> {
  const url = oracleUrl();
  let version: string;
  try {
    const response = await fetch(url, { method: 'POST', body: 'SELECT version() FORMAT TSVRaw' });
    version = (await response.text()).trim();
    if (!response.ok) {
      throw new Error(version);
    }
  } catch (error) {
    throw new Error(
      `no ClickHouse at ${url} (${(error as Error).message}); see scripts/oracle.ts for the container to run`,
      { cause: error },
    );
  }
  if (!version.startsWith(CLICKHOUSE_VERSION)) {
    throw new Error(
      `the oracle runs ClickHouse ${version} but the artifacts are generated from ${CLICKHOUSE_VERSION}`,
    );
  }
  return {
    url,
    async rows<T>(sql: string, payload: unknown): Promise<T[] | null> {
      // The payload travels as base64 so quoting and newlines are the
      // server's problem: a raw `param_q` fails with code 457 on a newline.
      const encoded = Buffer.from(JSON.stringify(payload)).toString('base64');
      const response = await fetch(`${url}?${new URLSearchParams({ param_b: encoded })}`, {
        method: 'POST',
        body: `${sql} FORMAT JSONCompactEachRow`,
      });
      const text = await response.text();
      if (!response.ok) {
        return null;
      }
      return text
        .trim()
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as T);
    },
  };
}

/** Returns each statement as a `q` row with its input position. */
export const BATCH_SOURCE = `(SELECT arrayJoin(arrayEnumerate(qs)) AS i, qs[i] AS q FROM (SELECT JSONExtract(base64Decode({b:String}), 'Array(String)') AS qs)) ORDER BY i`;

/** Read `--name value` from the command line, with a fallback. */
export function argument(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

/** Runs `work` over `items` with bounded concurrency and reports completed items. */
export async function parallel<T>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<void>,
  report: (done: number) => void,
): Promise<void> {
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (;;) {
        const index = next++;
        if (index >= items.length) {
          return;
        }
        await work(items[index]!, index);
        done++;
        if (done % 25 === 0) {
          report(done);
        }
      }
    }),
  );
}

/** Split `items` into batches of `size`. */
export function batches<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/** Write a progress line that overwrites itself. */
export function progress(text: string): void {
  process.stderr.write(`  ${text}\r`);
}

/** A statement's first characters on one line, for a report. */
export function excerpt(sql: string, length = 160): string {
  return JSON.stringify(sql.slice(0, length).replace(/\s+/g, ' '));
}
