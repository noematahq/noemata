import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { run } from '@noemata/app-bootstrap/run.ts';
import { waitForStartupReady } from './profile_startup_readiness.ts';
import { DEV_CLI_TELEMETRY } from './dev_cli_telemetry.ts';

const SERVER_ENTRY = path.join(ROOT_DIR, 'apps/noemata-app/.build/server/start.mjs');
const BUILD_DIR = path.join(ROOT_DIR, 'apps/noemata-app/.build');
const DEFAULT_OUT_ROOT = path.join(ROOT_DIR, '.profile');
const PROFILER_BIN = path.join(ROOT_DIR, 'apps/profiler/src/bin/profile.ts');
const READY_TIMEOUT_MS = 30_000;
const PROFILE_CUSHION_MS = 750;

interface BaselineRun {
  readonly readyMs: number;
  readonly rssMb: number;
  readonly threadCount: number;
}

void run(
  async ({ args, logger }) => {
    await fs.stat(BUILD_DIR).catch(() => {
      throw new Error(`Production build not found at ${BUILD_DIR}. Run \`pnpm build\` first.`);
    });

    const outRoot = String(args.values['out-dir'] ?? DEFAULT_OUT_ROOT);
    const capturedAt = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = path.join(outRoot, capturedAt);
    const viewer = args.values.viewer as 'none' | 'chrome' | 'speedscope';

    await fs.mkdir(outDir, { recursive: true });

    logger.info(`[profile] baseline: measuring time-to-ready and RSS`);
    const baseline = await measureBaseline(outDir);
    logger.info(
      `[profile] baseline: ready=${baseline.readyMs} ms, RSS=${baseline.rssMb.toFixed(1)} MB, threads=${baseline.threadCount}`,
    );

    const profileTimeoutMs = baseline.readyMs + PROFILE_CUSHION_MS;

    logger.info(`[profile] cpu profile (timeout ${profileTimeoutMs} ms)`);
    const cpu = await runProfiler({ kind: 'cpu', outDir, timeoutMs: profileTimeoutMs, viewer });

    logger.info(`[profile] heap profile (timeout ${profileTimeoutMs} ms)`);
    const heap = await runProfiler({ kind: 'heap', outDir, timeoutMs: profileTimeoutMs, viewer });

    const summary = renderSummary({ capturedAt, baseline, cpu, heap, outDir });
    const summaryPath = path.join(outDir, 'summary.md');
    const jsonPath = path.join(outDir, 'summary.json');
    await Promise.all([
      fs.writeFile(summaryPath, summary),
      fs.writeFile(
        jsonPath,
        JSON.stringify({ capturedAt, nodeVersion: process.version, baseline, cpu, heap }, null, 2),
      ),
    ]);

    logger.info(`[profile] wrote ${path.relative(ROOT_DIR, summaryPath)}`);
    logger.info(`[profile] wrote ${path.relative(ROOT_DIR, jsonPath)}`);
  },
  {
    telemetry: DEV_CLI_TELEMETRY,
    description:
      'Measure noemata-app production startup: time-to-ready, idle RSS, CPU profile, heap profile.',
    options: {
      'out-dir': {
        type: 'string',
        default: DEFAULT_OUT_ROOT,
        description: 'Where to write summary + per-run artifacts.',
      },
      viewer: {
        type: 'string',
        default: 'none',
        description: "One of 'none', 'speedscope', 'chrome'",
      },
    },
  },
);

async function measureBaseline(outDir: string): Promise<BaselineRun> {
  const logPath = path.join(outDir, 'baseline.log');
  const logStream = createWriteStream(logPath);
  const child = spawn(process.execPath, [SERVER_ENTRY, '--no-dev'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(logStream, { end: false });
  child.stderr.pipe(logStream, { end: false });

  const pid = child.pid;
  if (pid === undefined) {
    throw new Error('Failed to spawn baseline server process');
  }

  const t0 = process.hrtime.bigint();
  const readyMs = await waitForStartupReady(logPath, child, READY_TIMEOUT_MS, t0);
  const proc = readProcStatus(pid);

  child.kill('SIGTERM');
  await waitExit(child);
  logStream.end();

  return {
    readyMs,
    rssMb: proc.rssKb / 1024,
    threadCount: proc.threads,
  };
}

interface ProfilerRunOptions {
  readonly kind: 'cpu' | 'heap';
  readonly outDir: string;
  readonly timeoutMs: number;
  readonly viewer: 'speedscope' | 'chrome' | 'none';
}

interface ProfilerRunResult {
  readonly kind: 'cpu' | 'heap';
  readonly profilePath: string;
  readonly summaryPath: string;
}

async function runProfiler(options: ProfilerRunOptions): Promise<ProfilerRunResult> {
  const baseName = options.kind === 'cpu' ? 'cpu' : 'heap';
  const ext = options.kind === 'cpu' ? '.cpuprofile' : '.heapprofile';
  const summaryPath = path.join(options.outDir, `${baseName}_summary.md`);
  const profilePath = path.join(options.outDir, `${baseName}${ext}`);

  const result = spawnSync(
    process.execPath,
    [
      PROFILER_BIN,
      '--spawn',
      `--${options.kind}`,
      `--out=${options.outDir}`,
      `--name=${baseName}`,
      `--timeout=${options.timeoutMs}`,
      `--viewer=${options.viewer}`,
      '--report=markdown',
      `--report-out=${summaryPath}`,
      '--',
      process.execPath,
      SERVER_ENTRY,
      '--no-dev',
    ],
    { stdio: 'inherit' },
  );

  if (result.status !== 0) {
    throw new Error(
      `noemata-profile ${options.kind} run exited with status ${result.status ?? '?'}`,
    );
  }

  return { kind: options.kind, profilePath, summaryPath };
}

interface ProcStatus {
  readonly rssKb: number;
  readonly threads: number;
}

function readProcStatus(pid: number): ProcStatus {
  if (process.platform === 'linux') {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    return {
      rssKb: Number(status.match(/^VmRSS:\s+(\d+)/m)?.[1] ?? 0),
      threads: Number(status.match(/^Threads:\s+(\d+)/m)?.[1] ?? 0),
    };
  }
  return readProcStatusPs(pid);
}

/**
 * Fallback for platforms without procfs (macOS, BSD): `ps` reports RSS in KB,
 * and `ps -M` lists one line per thread after a single header row.
 */
function readProcStatusPs(pid: number): ProcStatus {
  const rss = spawnSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' });
  const threads = spawnSync('ps', ['-M', '-p', String(pid)], { encoding: 'utf8' });
  const threadLines = threads.stdout.split('\n').filter((line) => line.trim().length > 0);
  return {
    rssKb: Number(rss.stdout.trim()) || 0,
    threads: Math.max(threadLines.length - 1, 0),
  };
}

function waitExit(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve();
      return;
    }
    child.on('exit', () => resolve());
  });
}

interface RenderArgs {
  readonly capturedAt: string;
  readonly baseline: BaselineRun;
  readonly cpu: ProfilerRunResult;
  readonly heap: ProfilerRunResult;
  readonly outDir: string;
}

function renderSummary(args: RenderArgs): string {
  const rel = (p: string): string => path.relative(args.outDir, p);
  return [
    `# Startup profile — ${args.capturedAt}`,
    '',
    `Node ${process.version}.`,
    '',
    '## Baseline (no profiler attached)',
    '',
    '| Metric | Value |',
    '|---|---:|',
    `| Time to ready | ${args.baseline.readyMs} ms |`,
    `| RSS at ready | ${args.baseline.rssMb.toFixed(1)} MB |`,
    `| Threads at ready | ${args.baseline.threadCount} |`,
    '',
    '## Artifacts',
    '',
    `- CPU profile: \`${rel(args.cpu.profilePath)}\` — view with \`npx speedscope ${rel(args.cpu.profilePath)}\`.`,
    `- CPU summary: \`${rel(args.cpu.summaryPath)}\``,
    `- Heap profile: \`${rel(args.heap.profilePath)}\` — view with \`npx speedscope ${rel(args.heap.profilePath)}\`.`,
    `- Heap summary: \`${rel(args.heap.summaryPath)}\``,
    `- Baseline server log: \`baseline.log\``,
    '',
  ].join('\n');
}
