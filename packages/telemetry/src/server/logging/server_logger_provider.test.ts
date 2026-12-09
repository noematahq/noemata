import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const MODULE_URL = new URL('./server_logger_provider.ts', import.meta.url).href;
/** The package root, so a child's bare specifiers resolve against its dependencies. */
const PACKAGE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Run `body` against a fresh `ServerLoggerProvider` in a child process and
 * return the first line it logged.
 *
 * In a child because `pretty` writes through a `pino-pretty` worker and `json`
 * writes to fd 1 directly — neither goes through `process.stdout.write`, so
 * neither can be captured in-process. It also gives each case its own
 * `process.stdout.isTTY`, which is what the format default reads. pino flushes
 * the transport at exit, so no settling delay is needed.
 */
async function logLineFrom(body: string): Promise<string> {
  const { stdout } = await execFileAsync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { ServerLoggerProvider } = await import(${JSON.stringify(MODULE_URL)});\n${body}`,
    ],
    { cwd: PACKAGE_ROOT, encoding: 'utf8' },
  );
  return stdout.split('\n')[0];
}

describe('ServerLoggerProvider log format', () => {
  // What a log collector reads, and what a container gets. This is also the
  // shape that costs no `pino-pretty` worker — see `LogFormat`.
  it('writes newline-delimited JSON for json', async () => {
    const line = await logLineFrom(
      `new ServerLoggerProvider({ format: 'json' }).get().info('hello');`,
    );

    expect(JSON.parse(line)).toMatchObject({ level: 30, msg: 'hello' });
  });

  it('renders a human-readable line for pretty', async () => {
    const line = await logLineFrom(
      `new ServerLoggerProvider({ format: 'pretty' }).get().info('hello');`,
    );

    expect(line).toMatch(/^\[\d\d:\d\d:\d\d\.\d+] INFO \(\d+\): \[] hello$/);
  });
});

describe('ServerLoggerProvider default format', () => {
  // The branch that decides production behaviour: a container's stdout is a
  // pipe, so it must not pay for a `pino-pretty` worker without being asked.
  it('defaults to json when stdout is not a terminal', async () => {
    const line = await logLineFrom(`new ServerLoggerProvider().get().info('hello');`);

    expect(JSON.parse(line)).toMatchObject({ msg: 'hello' });
  });

  // `isTTY` is set before the provider is built rather than allocating a pty:
  // the function under test reads exactly this property.
  it('defaults to pretty when stdout is a terminal', async () => {
    const line = await logLineFrom(
      `process.stdout.isTTY = true; new ServerLoggerProvider().get().info('hello');`,
    );

    expect(line).toMatch(/INFO \(\d+\): \[] hello/);
  });
});

describe('ServerLoggerProvider trace correlation', () => {
  // `traceContextMixin` is unit-tested in `trace_context_mixin.test.ts`; this
  // asserts the provider hands it to pino, which is what puts `trace_id` on a
  // record and makes a log line reachable from its trace.
  it('stamps the active span onto a record it emits', async () => {
    const line = await logLineFrom(`
      const { AsyncLocalStorageContextManager } = await import('@opentelemetry/context-async-hooks');
      const { context, trace } = await import('@opentelemetry/api');
      context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
      const span = { spanContext: () => ({ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), traceFlags: 1 }) };
      const logger = new ServerLoggerProvider({ format: 'json' }).get();
      context.with(trace.setSpan(context.active(), span), () => logger.info('hello'));
    `);

    expect(JSON.parse(line)).toMatchObject({
      msg: 'hello',
      trace_id: 'a'.repeat(32),
      span_id: 'b'.repeat(16),
      trace_flags: '01',
    });
  });
});
