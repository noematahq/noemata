import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa, execaSync } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Runs hostmetricsreceiver in Docker and captures its records. Verifies that
 * each expected scraper emits metrics and that the live metric names include
 * every name in the committed sample.
 */

/** The package root, where the compose harness and its assets live. */
const SERVICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPOSE_FILE = path.resolve(SERVICE_DIR, 'docker-compose.yml');
const NAMESPACE = 'noemata-test-hostmetrics';
const OTELCOL_HEALTH_PORT = 13_141;
const SAMPLE_FILE = path.join(SERVICE_DIR, 'samples', 'hostmetrics.jsonl');

const dockerAvailable = isDockerAvailable();
const outDir = dockerAvailable ? fs.mkdtempSync(path.join('/tmp', `${NAMESPACE}-out-`)) : '';
const outFile = path.join(outDir, 'telemetry.jsonl');

describe.skipIf(!dockerAvailable)('hostmetricsreceiver integration (E2E)', () => {
  beforeAll(async () => {
    await compose(['down', '-v', '--remove-orphans']).catch(() => undefined);
    await compose(['up', '-d']);
    await waitForCollectorHealthy();
    // The collector scrapes every five seconds. Wait for several intervals.
    await waitForRecords(12);
  }, 300_000);

  afterAll(async () => {
    await compose(['down', '-v', '--remove-orphans']).catch(() => undefined);
    fs.rmSync(outDir, { recursive: true, force: true });
  }, 60_000);

  it('emits at least one metric from every expected scraper', async () => {
    const records = await readRecords();
    const metricNames = uniqueMetricNames(records);

    // Each of these fragments is an unambiguous signature for one scraper.
    const scraperSignatures: Array<[string, RegExp]> = [
      ['cpu', /^system\.cpu\./],
      ['memory', /^system\.memory\./],
      ['disk', /^system\.disk\./],
      ['filesystem', /^system\.filesystem\./],
      ['network', /^system\.network\./],
      ['load', /^system\.cpu\.load_average\./],
      ['paging', /^system\.paging\./],
      ['processes', /^system\.processes\./],
      ['process', /^process\.(cpu|memory|disk)\./],
    ];
    for (const [scraper, pattern] of scraperSignatures) {
      expect(
        metricNames.some((name) => pattern.test(name)),
        `expected at least one metric matching ${pattern} (${scraper} scraper). Got: ${metricNames.slice(0, 10).join(', ')}…`,
      ).toBe(true);
    }
  });

  it('live capture is a superset of the committed sample', async () => {
    const records = await readRecords();
    const live = new Set(uniqueMetricNames(records));

    const sampleMetricNames = readSampleMetricNames();
    // `sample` being empty means no reference was committed yet — skip.
    if (sampleMetricNames.length === 0) {
      return;
    }
    const missing = sampleMetricNames.filter((n) => !live.has(n));
    expect(
      missing,
      `metric names in samples/hostmetrics.jsonl missing from live capture: ${missing.join(', ')}`,
    ).toEqual([]);
  });
});

function compose(args: string[]): ReturnType<typeof execa> {
  return execa('docker', ['compose', '-p', NAMESPACE, '-f', COMPOSE_FILE, ...args], {
    cwd: SERVICE_DIR,
    stdio: 'pipe',
    env: {
      ...process.env,
      COMPOSE_PROJECT_NAME: NAMESPACE,
      CONTAINER_PREFIX: NAMESPACE,
      OTELCOL_HEALTH_HOST_PORT: String(OTELCOL_HEALTH_PORT),
      OTELCOL_OUT_DIR: outDir,
    },
  });
}

async function waitForCollectorHealthy(timeoutMs = 30_000): Promise<void> {
  const url = `http://127.0.0.1:${OTELCOL_HEALTH_PORT}/`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) {
        return;
      }
    } catch {
      // still starting
    }
    await delay(500);
  }
  throw new Error(`collector health_check at ${url} did not respond within ${timeoutMs}ms`);
}

async function waitForRecords(minCount: number, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const records = await readRecords();
    if (records.length >= minCount) {
      return;
    }
    await delay(1_000);
  }
  throw new Error(`fewer than ${minCount} records arrived within ${timeoutMs}ms`);
}

async function readRecords(): Promise<unknown[]> {
  try {
    const raw = await fs.promises.readFile(outFile, 'utf-8');
    return raw
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as unknown);
  } catch {
    return [];
  }
}

function uniqueMetricNames(records: unknown[]): string[] {
  const names = new Set<string>();
  for (const record of records) {
    const resourceMetrics = (record as { resourceMetrics?: unknown[] }).resourceMetrics ?? [];
    for (const rm of resourceMetrics) {
      const scopeMetrics = (rm as { scopeMetrics?: unknown[] }).scopeMetrics ?? [];
      for (const sm of scopeMetrics) {
        const metrics = (sm as { metrics?: Array<{ name?: string }> }).metrics ?? [];
        for (const m of metrics) {
          if (typeof m.name === 'string') {
            names.add(m.name);
          }
        }
      }
    }
  }
  return [...names].sort();
}

function readSampleMetricNames(): string[] {
  if (!fs.existsSync(SAMPLE_FILE)) {
    return [];
  }
  const raw = fs.readFileSync(SAMPLE_FILE, 'utf-8');
  const records = raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as unknown);
  return uniqueMetricNames(records);
}

function isDockerAvailable(): boolean {
  try {
    return execaSync('docker', ['compose', 'version'], { reject: false }).exitCode === 0;
  } catch {
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
