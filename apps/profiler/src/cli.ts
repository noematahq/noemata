import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import * as p from '@clack/prompts';
import { closeRemoteInspector, readTargetPid, tryConnectCdp } from './attach/cdp_client.ts';
import { listNodeProcesses } from './attach/node_processes.ts';
import { CancelledError, InspectorConflictError, ProcessNotFoundError } from './errors.ts';
import { profile } from './profiler.ts';
import { summarizeCpuProfile } from './report/cpu_summary.ts';
import { renderCpuSummary, renderHeapSummary } from './report/format.ts';
import { summarizeHeapProfile } from './report/heap_summary.ts';
import type { V8CpuProfile, V8SamplingHeapProfile } from './report/v8_profile_types.ts';
import type { AttachTarget, ProfileKind, ProfileResult, ReportFormat } from './types.ts';
import { openInViewer, type ViewerKind } from './viewer/open.ts';

const HELP = `noemata-profile — attach to or spawn any Node.js process and capture a profile.

Usage:
  noemata-profile [options]                              # pick a running Node process interactively
  noemata-profile --grep <filter> [options]              # pre-filter the picker
  noemata-profile --spawn [options] -- <command> [...]   # spawn the trailing command
  noemata-profile --in <file> --report=<fmt>             # re-summarize an existing profile

Target:
  (default)                  Show a picker of running Node.js processes and attach
                             to the one you select.
  --grep <filter>            Pre-filter the picker list by matching this substring
                             against each process's command line.
  --spawn                    Spawn the command after \`--\` with --inspect-wait;
                             profile covers the child's entire lifetime.

Profile:
  --cpu                      CPU sampling profile (.cpuprofile). Default.
  --heap                     Sampling heap allocation profile (.heapprofile).
  --heap-mode=sampling|snapshot
                             For --heap: sampling (default) or full retained snapshot
                             (.heapsnapshot — only viewable in Chrome / VS Code).
  --heap-sampling-bytes <n>  Sampling interval in bytes (default 32768).
  --cpu-sampling-us <n>      CPU sampling interval in microseconds (V8 default 1000).
                             Lower it (e.g. 100) to resolve individual call
                             frames; raise it to shrink the profile.

Output:
  --out <dir>                Output directory (default: OS tmp dir).
  --name <basename>          Override the file basename (extension is appended).
  --viewer=speedscope|chrome|none
                             Open the file in a viewer when done (default: speedscope).
                             "chrome" hands the file to the OS default opener.
  --report=text|json|markdown|none
                             Print a top-N summary to stdout (default: text on a TTY,
                             none otherwise). \`none\` explicitly suppresses output.
  --report-top <n>           Limit the summary to N rows per section (default: 20).
  --report-out <path>        Write the summary to <path> instead of stdout.
  --in <file>                Skip profiling; just summarize this existing file.

Lifecycle:
  --timeout <ms>             Stop profiling after <ms> milliseconds.
  --inspector-port <n>       Inspector port (default 9229). Only meaningful with
                             --spawn; --inspect-wait listens on the requested port.
  --close-inspector          Connect to whatever's on --inspector-port and tell
                             it to close itself (via process._debugEnd()).
                             Useful when a previous attach session left the
                             socket open. Skips profiling.

  -h, --help                 Show this help.

Examples:
  noemata-profile --timeout 10000
  noemata-profile --grep noemata-app --heap
  noemata-profile --spawn --cpu -- node ./src/server/start.ts --no-dev
  noemata-profile --in ./tmp/profile.cpuprofile --report=markdown --report-top=30
  noemata-profile --close-inspector
`;

interface ParsedFlags {
  grep?: string;
  spawn: boolean;
  closeInspector: boolean;
  kind: ProfileKind;
  heapSamplingBytes?: number;
  cpuSamplingUs?: number;
  outDir?: string;
  name?: string;
  viewer: ViewerKind;
  /** undefined → no report; otherwise the requested format. */
  report?: ReportFormat;
  /** True iff the user explicitly wrote `--report=none` (vs defaulted to no report). */
  reportSuppressed: boolean;
  reportTop: number;
  reportOut?: string;
  inFile?: string;
  timeoutMs?: number;
  inspectorPort?: number;
  command: string[];
}

function parseEnumFlag<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  flag: string,
): T | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!allowed.includes(value as T)) {
    throw new Error(`${flag}: expected one of ${allowed.join('|')}, got "${value}"`);
  }
  return value as T;
}

function parsePositiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
    throw new Error(`${flag}: expected a positive integer, got "${value}"`);
  }
  return n;
}

function parseCliArgs(argv: string[]): ParsedFlags | { help: true } {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      grep: { type: 'string' },
      spawn: { type: 'boolean', default: false },
      cpu: { type: 'boolean', default: false },
      heap: { type: 'boolean', default: false },
      'heap-mode': { type: 'string' },
      'heap-sampling-bytes': { type: 'string' },
      'cpu-sampling-us': { type: 'string' },
      out: { type: 'string' },
      name: { type: 'string' },
      viewer: { type: 'string' },
      report: { type: 'string' },
      'report-top': { type: 'string' },
      'report-out': { type: 'string' },
      in: { type: 'string' },
      timeout: { type: 'string' },
      'inspector-port': { type: 'string' },
      'close-inspector': { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    return { help: true };
  }

  const hasInFile = typeof values.in === 'string' && values.in.length > 0;
  if (values.spawn && hasInFile) {
    throw new Error('--spawn cannot be combined with --in.');
  }

  const heapModeRaw = parseEnumFlag(
    values['heap-mode'] as string | undefined,
    ['sampling', 'snapshot'] as const,
    '--heap-mode',
  );

  let kind: ProfileKind = { type: 'cpu' };
  if (values.heap) {
    kind = { type: 'heap', mode: heapModeRaw ?? 'sampling' };
  } else if (values.cpu) {
    kind = { type: 'cpu' };
  } else if (heapModeRaw !== undefined) {
    kind = { type: 'heap', mode: heapModeRaw };
  }

  const viewer =
    parseEnumFlag(
      values.viewer as string | undefined,
      ['speedscope', 'chrome', 'none'] as const,
      '--viewer',
    ) ?? 'speedscope';

  const reportRaw = parseEnumFlag(
    values.report as string | undefined,
    ['text', 'json', 'markdown', 'none'] as const,
    '--report',
  );

  const isTty = process.stdout.isTTY === true;
  const reportSuppressed = reportRaw === 'none';
  const resolvedReport: ReportFormat | undefined =
    reportRaw === 'none' ? undefined : (reportRaw ?? (isTty ? 'text' : undefined));

  return {
    grep: typeof values.grep === 'string' ? values.grep : undefined,
    spawn: values.spawn ?? false,
    closeInspector: values['close-inspector'] ?? false,
    kind,
    cpuSamplingUs: parsePositiveInt(
      values['cpu-sampling-us'] as string | undefined,
      '--cpu-sampling-us',
    ),
    heapSamplingBytes: parsePositiveInt(
      values['heap-sampling-bytes'] as string | undefined,
      '--heap-sampling-bytes',
    ),
    outDir: values.out as string | undefined,
    name: values.name as string | undefined,
    viewer,
    report: resolvedReport,
    reportSuppressed,
    reportTop: parsePositiveInt(values['report-top'] as string | undefined, '--report-top') ?? 20,
    reportOut: values['report-out'] as string | undefined,
    inFile: hasInFile ? (values.in as string) : undefined,
    timeoutMs: parsePositiveInt(values.timeout as string | undefined, '--timeout'),
    inspectorPort: parsePositiveInt(
      values['inspector-port'] as string | undefined,
      '--inspector-port',
    ),
    command: positionals,
  };
}

/**
 * Truncate `text` so it fits in `maxLen` characters, preserving both
 * ends with an ellipsis between them. Most process commands start with
 * `/usr/local/bin/node` (low signal) and end with the script path +
 * flags (high signal), so we bias the kept characters toward the tail.
 */
export function truncateMiddle(text: string, maxLen: number): string {
  if (maxLen <= 0 || text.length <= maxLen) {
    return text;
  }
  if (maxLen === 1) {
    return '…';
  }
  const remaining = maxLen - 1;
  const head = Math.max(1, Math.floor(remaining * 0.35));
  const tail = remaining - head;
  return `${text.slice(0, head)}…${text.slice(text.length - tail)}`;
}

/**
 * Compute how many characters of the command can fit on one terminal
 * row when prefixed by a right-aligned PID column. @clack draws each
 * option as `<bullet><space><label>` and renders the hint on its own
 * row, so we only need to budget against the label width.
 *
 * The reserved value covers @clack's bullet + leading space (~4 cols)
 * plus the PID column + two-space separator, with a safety margin so
 * line-final characters never push the cursor onto the next row.
 */
function maxCommandWidthFor(pidColumnWidth: number): number {
  const columns = process.stdout.columns ?? 80;
  const reserved = pidColumnWidth + 2 + 4 + 1;
  return Math.max(20, columns - reserved);
}

async function pickProcessInteractively(grep: string | undefined): Promise<number> {
  if (!process.stdin.isTTY) {
    throw new ProcessNotFoundError(
      'Interactive process picker requires a TTY. Use --spawn to launch a target, or run from an interactive shell.',
    );
  }

  const candidates = await listNodeProcesses(grep ?? '');
  if (candidates.length === 0) {
    throw new ProcessNotFoundError(
      grep
        ? `No Node.js process matched "${grep}".`
        : 'No Node.js processes found. Start one or use --spawn to launch a target.',
    );
  }

  const pidColumnWidth = Math.max(...candidates.map((c) => String(c.pid).length));
  const maxCommandLen = maxCommandWidthFor(pidColumnWidth);

  const selection = await p.select({
    message: grep ? `Select a Node.js process (filter: "${grep}")` : 'Select a Node.js process',
    options: candidates.map((c) => ({
      value: c.pid,
      label: `${String(c.pid).padStart(pidColumnWidth)}  ${truncateMiddle(c.command, maxCommandLen)}`,
      hint: c.ports.length ? `listening on :${c.ports.join(', :')}` : undefined,
    })),
  });

  if (p.isCancel(selection)) {
    throw new CancelledError('Process picker cancelled.');
  }

  return selection;
}

function inferKindFromFile(filePath: string): ProfileKind {
  if (filePath.endsWith('.heapprofile')) {
    return { type: 'heap', mode: 'sampling' };
  }
  if (filePath.endsWith('.heapsnapshot')) {
    return { type: 'heap', mode: 'snapshot' };
  }
  return { type: 'cpu' };
}

/**
 * Render a summary from a freshly captured profile (in-memory `content`)
 * or by reading the profile file back from disk (`--in`), then either
 * print it or write it to `outPath`.
 *
 * Heap snapshots aren't summarized: their format is the entire
 * retained-object graph, which is meant for Chrome DevTools / VS Code.
 */
async function summarizeAndEmit({
  filePath,
  content,
  kind,
  format,
  top,
  outPath,
}: {
  filePath: string;
  content?: string;
  kind: ProfileKind;
  format: ReportFormat;
  top: number;
  outPath?: string;
}): Promise<void> {
  if (kind.type === 'heap' && kind.mode === 'snapshot') {
    process.stderr.write(
      `(heap snapshots are not summarized — open ${filePath} in Chrome DevTools or VS Code.)\n`,
    );
    return;
  }
  const raw = content ?? (await readFile(filePath, 'utf-8'));
  const rendered =
    kind.type === 'cpu'
      ? renderCpuSummary(summarizeCpuProfile(JSON.parse(raw) as V8CpuProfile, { top }), format)
      : renderHeapSummary(
          summarizeHeapProfile(JSON.parse(raw) as V8SamplingHeapProfile, { top }),
          format,
        );
  if (outPath) {
    await writeFile(outPath, rendered, 'utf-8');
    process.stderr.write(`Wrote summary to ${outPath}\n`);
  } else {
    process.stdout.write(`${rendered}\n`);
  }
}

/**
 * If a CPU profile is dominated by `(idle)` samples, Speedscope's
 * default "Time Order" view shows the full timeline — so the real-work
 * blocks end up too thin to see. Suggest the views that collapse idle
 * gaps so the user knows where to look.
 */
function idleDominatedHint(content: string, kind: ProfileKind): string | undefined {
  if (kind.type !== 'cpu') {
    return undefined;
  }
  const profile = JSON.parse(content) as V8CpuProfile;
  const idleNodeIds = new Set(
    profile.nodes.filter((n) => n.callFrame.functionName === '(idle)').map((n) => n.id),
  );
  let idleUs = 0;
  let totalUs = 0;
  for (let i = 0; i < profile.samples.length; i++) {
    const delta = profile.timeDeltas[i] ?? 0;
    totalUs += delta;
    if (idleNodeIds.has(profile.samples[i])) {
      idleUs += delta;
    }
  }
  if (totalUs === 0 || idleUs / totalUs < 0.8) {
    return undefined;
  }
  const pct = Math.round((idleUs / totalUs) * 100);
  return (
    `Hint: this profile is ${pct}% idle — Speedscope's default "Time Order" view ` +
    `will look mostly empty. Switch to "Left Heavy" or "Sandwich" (top-right toggle) ` +
    `to see the real work.`
  );
}

function printError(error: unknown): void {
  if (error instanceof Error) {
    process.stderr.write(`error: ${error.message}\n`);
    return;
  }
  process.stderr.write(`error: ${String(error)}\n`);
}

async function resolveTarget(flags: ParsedFlags): Promise<AttachTarget> {
  if (flags.spawn) {
    if (flags.command.length === 0) {
      throw new Error('--spawn requires a command after `--`. Example: --spawn -- node script.ts');
    }
    return { type: 'spawn', command: flags.command };
  }
  const pid = await pickProcessInteractively(flags.grep);
  return { type: 'pid', pid };
}

/**
 * Offer to close the leftover inspector when we detect a PID conflict.
 * On a TTY we ask via @clack; on non-TTY we print actionable guidance
 * and let the caller surface the original error.
 *
 * Returns `true` iff the inspector was closed and the caller should
 * retry. Throws `CancelledError` if the user cancels the prompt.
 */
async function resolveInspectorConflict(
  error: InspectorConflictError,
  signal: AbortSignal,
): Promise<boolean> {
  if (!process.stdin.isTTY) {
    process.stderr.write(
      `error: ${error.message}\n` +
        `Run \`noemata-profile --close-inspector${
          error.port === 9229 ? '' : ` --inspector-port=${error.port}`
        }\` to free the port, or kill pid ${error.actualPid}.\n`,
    );
    return false;
  }
  const answer = await p.confirm({
    message:
      `Inspector on port ${error.port} is held by pid ${error.actualPid} ` +
      `(likely a leftover from a previous attach). ` +
      `Close it so we can attach to pid ${error.expectedPid}?`,
    initialValue: true,
  });
  if (p.isCancel(answer)) {
    throw new CancelledError('Cancelled at conflict prompt.');
  }
  if (!answer) {
    return false;
  }
  const closedPid = await closeInspectorOnPort(error.port, signal);
  process.stderr.write(
    `Closed inspector on port ${error.port}${
      closedPid !== undefined ? ` (was held by pid ${closedPid})` : ''
    }.\n`,
  );
  // Give the kernel a beat to fully release the listening socket
  // before our SIGUSR1 retry asks Node to bind to it again.
  await new Promise<void>((resolve) => setTimeout(resolve, 200));
  return true;
}

/**
 * Connect to whatever's on `port`, ask it to close its inspector, and
 * report the previous owner pid (or `undefined` if nothing was there).
 * Used both by `--close-inspector` and by the in-flight conflict
 * resolution prompt.
 */
async function closeInspectorOnPort(
  port: number,
  signal: AbortSignal,
): Promise<number | undefined> {
  const client = await tryConnectCdp({ port, signal });
  if (!client) {
    return undefined;
  }
  const pid = await readTargetPid(client, signal);
  await closeRemoteInspector(client);
  await client.close().catch(() => {});
  return pid;
}

export async function runCli(argv: string[]): Promise<number> {
  let parsed: ReturnType<typeof parseCliArgs>;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    printError(error);
    process.stderr.write(`\n${HELP}`);
    return 2;
  }

  if ('help' in parsed) {
    process.stdout.write(HELP);
    return 0;
  }

  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    if (parsed.closeInspector) {
      const port = parsed.inspectorPort ?? 9229;
      const closedPid = await closeInspectorOnPort(port, controller.signal);
      if (closedPid === undefined) {
        process.stderr.write(`No inspector listening on port ${port}.\n`);
      } else {
        process.stderr.write(`Closed inspector on port ${port} (was held by pid ${closedPid}).\n`);
      }
      return 0;
    }

    if (parsed.inFile) {
      if (parsed.reportSuppressed) {
        process.stderr.write('--report=none with --in: nothing to do.\n');
        return 0;
      }
      await summarizeAndEmit({
        filePath: parsed.inFile,
        kind: inferKindFromFile(parsed.inFile),
        format: parsed.report ?? 'text',
        top: parsed.reportTop,
        outPath: parsed.reportOut,
      });
      return 0;
    }

    const target = await resolveTarget(parsed);
    const profileOptions = {
      target,
      kind: parsed.kind,
      inspectorPort: parsed.inspectorPort,
      timeoutMs: parsed.timeoutMs,
      signal: controller.signal,
      outDir: parsed.outDir,
      fileName: parsed.name,
      heapSamplingIntervalBytes: parsed.heapSamplingBytes,
      cpuSamplingIntervalUs: parsed.cpuSamplingUs,
      onAttached: ({ pid }: { pid: number }) => process.stderr.write(`Attached to pid ${pid}.\n`),
      onSpawnedRunning: () => process.stderr.write(`Spawned child running; profiling started.\n`),
    };
    let result: ProfileResult;
    try {
      result = await profile(profileOptions);
    } catch (error) {
      if (!InspectorConflictError.is(error)) {
        throw error;
      }
      const resolved = await resolveInspectorConflict(error, controller.signal);
      if (!resolved) {
        throw error;
      }
      result = await profile(profileOptions);
    }

    process.stderr.write(
      `Wrote ${result.filePath} (${result.durationMs}ms, kind=${describeKind(result.kind)}).\n`,
    );

    if (parsed.report) {
      await summarizeAndEmit({
        filePath: result.filePath,
        content: result.content,
        kind: result.kind,
        format: parsed.report,
        top: parsed.reportTop,
        outPath: parsed.reportOut,
      });
    }

    if (parsed.viewer !== 'none') {
      try {
        openInViewer(result.filePath, parsed.viewer);
        process.stderr.write(`Opened in ${parsed.viewer}.\n`);
      } catch (error) {
        printError(error);
      }
      if (parsed.viewer === 'speedscope') {
        process.stderr.write(`Re-open with: npx speedscope ${result.filePath}\n`);
        const hint = idleDominatedHint(result.content, result.kind);
        if (hint) {
          process.stderr.write(`${hint}\n`);
        }
      }
    }

    return 0;
  } catch (error) {
    if (CancelledError.is(error)) {
      process.stderr.write(`${error.message}\n`);
      return 130;
    }
    printError(error);
    return 1;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

function describeKind(kind: ProfileKind): string {
  return kind.type === 'cpu' ? 'cpu' : `heap-${kind.mode}`;
}
