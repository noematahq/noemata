import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RunReport } from './run_report.ts';
import { writeRunReport } from './write_run_report.ts';

function report(overrides: Partial<RunReport> = {}): RunReport {
  return {
    runId: 'run-1',
    ok: true,
    routeId: 'services/checkout',
    path: '@frames/services/checkout.frame.json',
    params: {},
    window: { requested: null, effective: null },
    settled: true,
    // 2026-07-25T14:12:33Z
    startedAt: Date.UTC(2026, 6, 25, 14, 12, 33),
    durationMs: 1_421,
    errors: [],
    failedQueries: [],
    viewIssues: [],
    pendingNodes: [],
    telemetryRecording: true,
    stats: {
      queryCount: 0,
      cachedQueryCount: 0,
      inMemoryQueryCount: 0,
      dbTimeMs: 0,
      errorCount: 0,
      loadEnd: 0,
    },
    preview: null,
    telemetry: { inspectables: [], loadStart: 0 },
    ...overrides,
  };
}

async function withProject(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'run-report-'));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

describe('writeRunReport', () => {
  it('writes to a timestamped path under .data/runs and reports a relative path', async () => {
    await withProject(async (dir) => {
      const written = await writeRunReport({
        report: report(),
        projectDir: dir,
        cwd: dir,
        out: undefined,
      });
      expect(written).toBe('.data/runs/services-checkout-20260725T141233.json');
      expect(JSON.parse(await fs.readFile(path.join(dir, written), 'utf-8'))).toEqual(report());
    });
  });

  it('reports an absolute path when the project is not under the cwd', async () => {
    // The report lives under the project, which is often not where the command
    // ran — a project-relative path would name a file that isn't there.
    await withProject(async (dir) => {
      const elsewhere = await fs.mkdtemp(path.join(os.tmpdir(), 'elsewhere-'));
      const written = await writeRunReport({
        report: report(),
        projectDir: dir,
        cwd: elsewhere,
        out: undefined,
      });
      expect(path.isAbsolute(written)).toBe(true);
      expect(written).toBe(path.join(dir, '.data/runs/services-checkout-20260725T141233.json'));
      await fs.rm(elsewhere, { recursive: true, force: true });
    });
  });

  it('flattens a route into a filename-safe slug', async () => {
    await withProject(async (dir) => {
      const written = await writeRunReport({
        report: report({ routeId: '@opentelemetry/views/traces' }),
        projectDir: dir,
        cwd: dir,
        out: undefined,
      });
      expect(written).toBe('.data/runs/opentelemetry-views-traces-20260725T141233.json');
    });
  });

  it('creates the directory when it does not exist yet', async () => {
    await withProject(async (dir) => {
      await writeRunReport({ report: report(), projectDir: dir, cwd: dir, out: undefined });
      expect(await fs.readdir(path.join(dir, '.data', 'runs'))).toHaveLength(1);
    });
  });

  it('honours --out, reporting a path inside the cwd relative to it', async () => {
    await withProject(async (dir) => {
      const written = await writeRunReport({
        report: report(),
        projectDir: dir,
        cwd: dir,
        out: path.join(dir, 'reports', 'latest.json'),
      });
      expect(written).toBe('reports/latest.json');
      expect(JSON.parse(await fs.readFile(path.join(dir, written), 'utf-8')).runId).toBe('run-1');
    });
  });

  it('reports an --out path outside the cwd absolutely, since a relative one would mislead', async () => {
    await withProject(async (dir) => {
      const outside = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'elsewhere-')), 'r.json');
      const written = await writeRunReport({
        report: report(),
        projectDir: dir,
        cwd: dir,
        out: outside,
      });
      expect(written).toBe(outside);
    });
  });

  it('resolves a relative --out against the cwd, not the project', async () => {
    await withProject(async (dir) => {
      const elsewhere = await fs.mkdtemp(path.join(os.tmpdir(), 'elsewhere-'));
      const written = await writeRunReport({
        report: report(),
        projectDir: dir,
        cwd: elsewhere,
        out: 'r.json',
      });
      expect(written).toBe('r.json');
      expect(JSON.parse(await fs.readFile(path.join(elsewhere, 'r.json'), 'utf-8')).runId).toBe(
        'run-1',
      );
      await fs.rm(elsewhere, { recursive: true, force: true });
    });
  });
});
