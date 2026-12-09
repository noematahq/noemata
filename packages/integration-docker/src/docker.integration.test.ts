import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execa, execaSync } from 'execa';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** End-to-end coverage for Docker receiver metrics collected from workload containers. */

/** The package root, where the compose harness and its assets live. */
const SERVICE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPOSE_FILE = path.resolve(SERVICE_DIR, 'docker-compose.yml');
const NAMESPACE = 'noemata-test-docker';
const OTELCOL_HEALTH_PORT = 13_151;
const SAMPLE_FILE = path.join(SERVICE_DIR, 'frames', 'samples', 'docker.jsonl');

const dockerAvailable = isDockerAvailable();
const outDir = dockerAvailable ? fs.mkdtempSync(path.join('/tmp', `${NAMESPACE}-out-`)) : '';
const outFile = path.join(outDir, 'telemetry.jsonl');

describe.skipIf(!dockerAvailable)('docker integration (E2E)', () => {
  beforeAll(async () => {
    await compose(['down', '-v', '--remove-orphans']).catch(() => undefined);
    await compose(['up', '-d']);
    await waitForCollectorHealthy();
    await waitForRecords(6);
  }, 300_000);

  afterAll(async () => {
    await compose(['down', '-v', '--remove-orphans']).catch(() => undefined);
    fs.rmSync(outDir, { recursive: true, force: true });
  }, 60_000);

  it('emits the core container metric families (cpu / memory / network / blockio)', async () => {
    const records = await readRecords();
    const names = uniqueMetricNames(records);
    for (const pattern of [
      /^container\.cpu\./,
      /^container\.memory\./,
      /^container\.network\./,
      /^container\.blockio\./,
    ]) {
      expect(
        names.some((n) => pattern.test(n)),
        `expected at least one metric matching ${pattern}. Got: ${names.slice(0, 10).join(', ')}…`,
      ).toBe(true);
    }
  });

  it('reports metrics for each of the workload containers', async () => {
    const records = await readRecords();
    const containerNames = uniqueContainerNames(records);
    for (const expected of ['cpu', 'mem', 'net']) {
      expect(
        containerNames.some((n) => n.endsWith(`-${expected}`)),
        `expected a container name ending with -${expected}. Got: ${containerNames.join(', ')}`,
      ).toBe(true);
    }
  });

  it('reports CPU limits only for workloads with a configured quota', async () => {
    const records = await readRecords();
    const limits = containerLimitCores(records);
    expect(limits).toEqual({ [`${NAMESPACE}-cpu`]: 0.5 });
  });

  it('live capture is a superset of the committed sample', async () => {
    if (!fs.existsSync(SAMPLE_FILE)) {
      return;
    }
    const records = await readRecords();
    const live = new Set(uniqueMetricNames(records));
    const sampleNames = readSampleMetricNames();
    if (sampleNames.length === 0) return;
    const missing = sampleNames.filter((n) => !live.has(n));
    expect(missing, `metric names missing from live capture: ${missing.join(', ')}`).toEqual([]);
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
      const r = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      if (r.ok) return;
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
    if ((await readRecords()).length >= minCount) return;
    await delay(1_000);
  }
  throw new Error(`fewer than ${minCount} records in ${timeoutMs}ms`);
}

async function readRecords(): Promise<unknown[]> {
  try {
    const raw = await fs.promises.readFile(outFile, 'utf-8');
    return raw
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as unknown);
  } catch {
    return [];
  }
}

function uniqueMetricNames(records: unknown[]): string[] {
  const names = new Set<string>();
  for (const record of records) {
    for (const rm of (record as { resourceMetrics?: unknown[] }).resourceMetrics ?? []) {
      for (const sm of (rm as { scopeMetrics?: unknown[] }).scopeMetrics ?? []) {
        for (const m of (sm as { metrics?: Array<{ name?: string }> }).metrics ?? []) {
          if (typeof m.name === 'string') names.add(m.name);
        }
      }
    }
  }
  return [...names].sort();
}

function uniqueContainerNames(records: unknown[]): string[] {
  const names = new Set<string>();
  for (const record of records) {
    for (const rm of (record as { resourceMetrics?: unknown[] }).resourceMetrics ?? []) {
      const attrs =
        (
          rm as {
            resource?: { attributes?: Array<{ key: string; value: { stringValue?: string } }> };
          }
        ).resource?.attributes ?? [];
      const entry = attrs.find((a) => a.key === 'container.name');
      if (entry?.value.stringValue) {
        names.add(entry.value.stringValue);
      }
    }
  }
  return [...names];
}

/** Latest `container.cpu.limit` reading per container, in cores. */
function containerLimitCores(records: unknown[]): Record<string, number> {
  const cores: Record<string, number> = {};
  for (const record of records) {
    for (const rm of (record as { resourceMetrics?: unknown[] }).resourceMetrics ?? []) {
      const typed = rm as {
        resource?: { attributes?: Array<{ key: string; value: { stringValue?: string } }> };
        scopeMetrics?: Array<{
          metrics?: Array<{ name?: string; gauge?: { dataPoints?: Array<{ asDouble?: number }> } }>;
        }>;
      };
      const container = typed.resource?.attributes?.find((a) => a.key === 'container.name')?.value
        .stringValue;
      if (!container) {
        continue;
      }
      for (const sm of typed.scopeMetrics ?? []) {
        for (const m of sm.metrics ?? []) {
          if (m.name !== 'container.cpu.limit') {
            continue;
          }
          const value = m.gauge?.dataPoints?.[0]?.asDouble;
          if (typeof value === 'number') {
            cores[container] = value;
          }
        }
      }
    }
  }
  return cores;
}

function readSampleMetricNames(): string[] {
  const raw = fs.readFileSync(SAMPLE_FILE, 'utf-8');
  const records = raw
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as unknown);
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
  return new Promise((r) => setTimeout(r, ms));
}
