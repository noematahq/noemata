import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import exitHook from 'exit-hook';
import { initServerTelemetry, onShutdown, ServerLoggerProvider } from '@noemata/telemetry/server';
import { run } from './run.ts';
import type { RunTelemetry } from './types.ts';

vi.mock('exit-hook', () => ({ default: vi.fn(), gracefulExit: vi.fn() }));
vi.mock('@noemata/telemetry/server', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  initServerTelemetry: vi.fn(),
  onShutdown: vi.fn(),
}));

const execFileAsync = promisify(execFile);

const RUN_MODULE = pathToFileURL(path.join(import.meta.dirname, 'run.ts')).href;

/**
 * Shutdown-hook module loaded by the child process. The child runs `node -e`,
 * so the module is referenced by file URL.
 */
const ON_SHUTDOWN_MODULE = import.meta.resolve('@noemata/telemetry/server');
const GRACEFUL_EXIT_ERROR_MODULE = import.meta.resolve('@noemata/std/graceful_exit_error.ts');

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Run a command built on {@link run} in a child process. The harness calls
 * `process.exit`, and the child lets the test inspect its exit code. A
 * placeholder fills the script-path slot expected by the harness under `node -e`.
 */
async function runHarness(args: string[], callback = ''): Promise<RunResult> {
  const source = `
    import { run } from ${JSON.stringify(RUN_MODULE)};
    await run(async () => { ${callback} }, {
      telemetry: { serviceName: 'noemata-test', trace: 'new' },
      usage: 'noemata demo [--known] [--value <v>]',
      description: 'A demo command.',
      options: {
        known: { type: 'boolean', default: false, description: 'A known flag.' },
        value: { type: 'string', description: 'A flag that takes a value.' },
      },
    });
  `;
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', source, '--', 'placeholder', ...args],
      {
        encoding: 'utf-8',
        timeout: 15000,
        env: { ...process.env, NOEMATA_TELEMETRY_ENABLED: 'false' },
      },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout: string; stderr: string };
    return { code: e.code ?? -1, stdout: e.stdout, stderr: e.stderr };
  }
}

describe('run — usage errors', () => {
  // Verify the harness formats parseArgs failures as usage errors.
  it('reports an unknown flag without a stack trace', async () => {
    const { code, stderr } = await runHarness(['--bogus-flag']);

    expect(code).toBe(1);
    expect(stderr).toContain("Unknown option '--bogus-flag'");
    expect(stderr).toContain('Usage: noemata demo');
    expect(stderr).toContain('--help');
    expect(stderr).not.toContain('node:internal');
    expect(stderr).not.toMatch(/^\s+at /m);
  });

  it('reports a missing option value the same way', async () => {
    const { code, stderr } = await runHarness(['--value']);

    expect(code).toBe(1);
    expect(stderr).toContain('--value');
    expect(stderr).not.toContain('node:internal');
  });

  it('prints help and exits 0 for --help', async () => {
    const { code, stdout } = await runHarness(['--help']);

    expect(code).toBe(0);
    expect(stdout).toContain('Usage: noemata demo');
    expect(stdout).toContain('A known flag.');
  });

  it('runs the callback and exits 0 when the flags parse', async () => {
    const { code, stderr } = await runHarness(['--known']);

    expect(code).toBe(0);
    expect(stderr).not.toContain('Unknown option');
  });
});

describe('run — shutdown on a signal', () => {
  async function runAndSignal(
    signal: NodeJS.Signals,
    returnAfterStartup = false,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const source = `
      import { run } from ${JSON.stringify(RUN_MODULE)};
      import { onShutdown } from ${JSON.stringify(ON_SHUTDOWN_MODULE)};
      await run(async ({ signal }) => {
        const keepAlive = setInterval(() => {}, 1000);
        onShutdown(async () => {
          process.stdout.write('teardown:start\\n');
          await new Promise(resolve => setTimeout(resolve, 50));
          process.stdout.write('teardown:done\\n');
          clearInterval(keepAlive);
        });
        signal.addEventListener('abort', () => process.stdout.write('aborted\\n'), { once: true });
        process.stdout.write('ready\\n');
        if (${returnAfterStartup}) {
          return;
        }
        try {
          await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
        } finally {
          await new Promise(resolve => setTimeout(resolve, 150));
          process.stdout.write('callback:cleaned\\n');
        }
      }, { options: {}, telemetry: { serviceName: 'noemata-test', trace: 'new' } });
    `;
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', source, '--', 'placeholder'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, NOEMATA_TELEMETRY_ENABLED: 'false' },
      },
    );
    let stdout = '';
    let stderr = '';
    let signalled = false;
    const timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.stderr.setEncoding('utf-8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (!signalled && stdout.includes('ready\n')) {
        signalled = true;
        child.kill(signal);
      }
    });
    try {
      const [code] = (await once(child, 'close')) as [number | null];
      return { code, stdout, stderr };
    } finally {
      clearTimeout(timeout);
      child.kill('SIGKILL');
    }
  }

  it.each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
  ] as const)(
    'waits for callback cleanup after %s and preserves exit code %i',
    async (signal, code) => {
      expect(await runAndSignal(signal)).toEqual({
        code,
        stdout: 'ready\naborted\nteardown:start\nteardown:done\ncallback:cleaned\n',
        stderr: '',
      });
    },
  );

  it('keeps the signal active after the startup callback returns', async () => {
    expect(await runAndSignal('SIGTERM', true)).toEqual({
      code: 143,
      stdout: 'ready\naborted\nteardown:start\nteardown:done\n',
      stderr: '',
    });
  });
});

describe('run — exit codes', () => {
  it('preserves process.exitCode when the event loop empties', async () => {
    const result = await runHarness([], 'process.exitCode = 7;');
    expect(result).toEqual({ code: 7, stdout: '', stderr: '' });
  });

  it.each([0, 3])('honors GracefulExitError(%i) without a fatal log', async (code) => {
    const result = await runHarness(
      [],
      `
      const { GracefulExitError } = await import(${JSON.stringify(import.meta.resolve('@noemata/std/graceful_exit_error.ts'))});
      throw new GracefulExitError(${code});
    `,
    );
    expect(result).toEqual({ code, stdout: '', stderr: '' });
  });

  it.each([undefined, 0, 7])('reports unexpected errors with initial exitCode %s', async (code) => {
    const result = await runHarness(
      [],
      `process.exitCode = ${code}; throw new Error('command failed');`,
    );
    expect(result.code).toBe(code === 7 ? 7 : 1);
    expect(result.stdout + result.stderr).toContain('command failed');
  });

  it('runs async shutdown hooks before a deliberate exit', async () => {
    const result = await runHarness(
      [],
      `
      const { onShutdown } = await import(${JSON.stringify(ON_SHUTDOWN_MODULE)});
      onShutdown(async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
        process.stdout.write('cleaned');
      });
      const { GracefulExitError } = await import(${JSON.stringify(import.meta.resolve('@noemata/std/graceful_exit_error.ts'))});
      throw new GracefulExitError(3);
    `,
    );
    expect(result).toEqual({ code: 3, stdout: 'cleaned', stderr: '' });
  });

  it('reports an AbortError without process cancellation as a failure', async () => {
    const result = await runHarness(
      [],
      "throw new DOMException('independent abort', 'AbortError');",
    );
    expect(result.code).toBe(1);
    expect(result.stdout + result.stderr).toContain('independent abort');
  });
});

it('flushes telemetry when shutdown starts during initialization', async () => {
  const initialization = Promise.withResolvers<Awaited<ReturnType<typeof initServerTelemetry>>>();
  const started = Promise.withResolvers<void>();
  const shutdown = vi.fn(async () => {});
  const handle = {
    logger: new ServerLoggerProvider({ level: 'fatal' }).get(),
    resourceAttributes: null,
    exportsTraces: false,
    shutdown,
  };
  vi.mocked(initServerTelemetry).mockImplementation(() => {
    started.resolve();
    return initialization.promise;
  });
  const previousListeners = process.listeners('beforeExit');
  const callback = vi.fn(async () => {});
  const running = run(callback, {
    args: [],
    telemetry: { serviceName: 'noemata-test', trace: 'new' },
  });
  try {
    await started.promise;
    const stop = vi.mocked(exitHook).mock.calls[0]?.[0];
    const clean = vi.mocked(onShutdown).mock.calls[0]?.[0];
    expect(stop).toBeDefined();
    expect(clean).toBeDefined();
    stop?.(143);
    const cleaning = clean?.();
    expect(shutdown).not.toHaveBeenCalled();
    initialization.resolve(handle);
    await running;
    await cleaning;
    expect(callback).not.toHaveBeenCalled();
    expect(shutdown).toHaveBeenCalledOnce();
  } finally {
    initialization.resolve(handle);
    await running;
    for (const listener of process.listeners('beforeExit')) {
      if (!previousListeners.includes(listener)) {
        process.off('beforeExit', listener);
      }
    }
    vi.clearAllMocks();
  }
});

it.each([undefined, 'staging'])(
  'emits development resource identity with environment override %s',
  async (environment) => {
    const source = `
    import { run } from ${JSON.stringify(RUN_MODULE)};
    await run(async ({ development, resourceAttributes }) => {
      process.stdout.write(JSON.stringify({
        development: development !== null,
        worktreeName: development?.worktreeName,
        environment: resourceAttributes['deployment.environment.name'],
        worktreeAttribute: resourceAttributes['noemata.worktree.name'] ?? null,
      }) + '\\n');
    }, { args: [], telemetry: { serviceName: 'noemata-test', trace: 'new' } });
  `;
    const env = { ...process.env };
    delete env.NOEMATA_TELEMETRY_ENVIRONMENT;
    delete env.NOEMATA_PROJECT_DIR;
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--input-type=module', '-e', source],
      {
        timeout: 15000,
        env: {
          ...env,
          NOEMATA_TELEMETRY_ENABLED: 'true',
          NOEMATA_TELEMETRY_COLLECTOR_HOSTS: '',
          ...(environment === undefined ? {} : { NOEMATA_TELEMETRY_ENVIRONMENT: environment }),
        },
      },
    );
    const result = JSON.parse(stdout) as {
      development: boolean;
      worktreeName: string | null;
      environment: string;
      worktreeAttribute: string | null;
    };
    expect(result).toEqual({
      development: true,
      worktreeName: result.worktreeName,
      environment: environment ?? 'development',
      worktreeAttribute: result.worktreeName,
    });
  },
);

/**
 * `@opentelemetry/api` as resolved by `@noemata/telemetry`, so the child shares
 * the API instance the harness registers its context manager on.
 */
const OTEL_API_MODULE = pathToFileURL(
  createRequire(fileURLToPath(ON_SHUTDOWN_MODULE)).resolve('@opentelemetry/api'),
).href;

const TRACE_ID = '61a72cf353c4ae685b6bcad41d1616ac';
const PARENT_SPAN_ID = '7a4c8aa169381f8a';
const PARENT_TRACEPARENT = `00-${TRACE_ID}-${PARENT_SPAN_ID}-01`;

interface ExportedSpan {
  name: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  attributes: { key: string; value: { intValue?: number } }[];
}

/**
 * Starts an OTLP/JSON collector on a free port that records every exported
 * span.
 */
async function startCollector(): Promise<{
  host: string;
  spans: ExportedSpan[];
  close(): Promise<void>;
}> {
  const spans: ExportedSpan[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.url === '/v1/traces') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
          resourceSpans: { scopeSpans: { spans: ExportedSpan[] }[] }[];
        };
        spans.push(
          ...body.resourceSpans.flatMap(({ scopeSpans }) => scopeSpans.flatMap((s) => s.spans)),
        );
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    spans,
    close: () => new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}

/**
 * Runs `run` in a child process with `TRACEPARENT` set and reports the
 * callback's service name, active span context, and `TRACEPARENT`.
 */
async function runWithTrace(
  trace: RunTelemetry['trace'],
  collectorHost: string,
  callback = '',
): Promise<{
  code: number;
  serviceName: string;
  active: { traceId: string; spanId: string } | null;
  traceparent: string | null;
}> {
  const source = `
    import { context, trace } from ${JSON.stringify(OTEL_API_MODULE)};
    import { run } from ${JSON.stringify(RUN_MODULE)};
    await run(async ({ resourceAttributes }) => {
      const active = trace.getSpanContext(context.active());
      process.stdout.write(JSON.stringify({
        serviceName: resourceAttributes['service.name'],
        active: active ? { traceId: active.traceId, spanId: active.spanId } : null,
        traceparent: process.env.TRACEPARENT ?? null,
      }) + '\\n');
      ${callback}
    }, { args: [], telemetry: { serviceName: 'noemata-cli', trace: ${JSON.stringify(trace)} } });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      NOEMATA_TELEMETRY_ENABLED: 'true',
      NOEMATA_TELEMETRY_COLLECTOR_HOSTS: collectorHost,
      NOEMATA_TELEMETRY_COLLECTOR_PROTOCOL: 'http/json',
      NOEMATA_TELEMETRY_LOGGING_ENABLED: 'false',
      NOEMATA_TELEMETRY_METRICS_ENABLED: 'false',
      TRACEPARENT: PARENT_TRACEPARENT,
    },
  });
  let stdout = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf-8')));
  const [code] = (await once(child, 'exit')) as [number];
  return { code, ...JSON.parse(stdout.split('\n')[0]!) };
}

describe('run — trace context', () => {
  it('runs the callback in an exported span under the inherited trace', async () => {
    const collector = await startCollector();
    try {
      const result = await runWithTrace(
        { environment: { span: 'noemata' } },
        collector.host,
        'process.exitCode = 3;',
      );
      const span = collector.spans.find(({ name }) => name === 'noemata');

      expect(result).toEqual({
        code: 3,
        serviceName: 'noemata-cli',
        active: { traceId: TRACE_ID, spanId: span?.spanId },
        traceparent: `00-${TRACE_ID}-${span?.spanId}-01`,
      });
      expect({
        traceId: span?.traceId,
        parentSpanId: span?.parentSpanId,
        exitCode: span?.attributes.find(({ key }) => key === 'process.exit.code')?.value,
      }).toEqual({ traceId: TRACE_ID, parentSpanId: PARENT_SPAN_ID, exitCode: { intValue: 3 } });
    } finally {
      await collector.close();
    }
  });

  it('records the exit code of a callback that throws', async () => {
    const collector = await startCollector();
    try {
      const result = await runWithTrace(
        { environment: { span: 'noemata' } },
        collector.host,
        `throw new (await import(${JSON.stringify(GRACEFUL_EXIT_ERROR_MODULE)})).GracefulExitError(4);`,
      );
      const span = collector.spans.find(({ name }) => name === 'noemata');

      expect({
        code: result.code,
        exitCode: span?.attributes.find(({ key }) => key === 'process.exit.code')?.value,
      }).toEqual({ code: 4, exitCode: { intValue: 4 } });
    } finally {
      await collector.close();
    }
  });

  it.each([
    { name: 'environment without an exporter', trace: { environment: { span: 'noemata' } } },
    { name: 'new', trace: 'new' },
  ] as const)('runs the callback without a span for trace $name', async ({ name, trace }) => {
    const result = await runWithTrace(trace, '');

    expect(result).toEqual({
      code: 0,
      serviceName: 'noemata-cli',
      active: null,
      // Without an exported span, child processes keep the inherited context.
      traceparent: name === 'new' ? null : PARENT_TRACEPARENT,
    });
  });
});
