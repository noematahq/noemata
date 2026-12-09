/**
 * A target process to attach to or spawn for profiling.
 *
 * - `pid`: attach to an existing Node.js process by PID. The profiler sends
 *   `SIGUSR1` to open the inspector if it isn't already listening.
 * - `port`: discover the PID listening on a TCP port (via `lsof -ti`) and
 *   attach as above.
 * - `spawn`: launch a new command with `NODE_OPTIONS=--inspect-wait=<port>`
 *   so the child blocks on first line until the profiler attaches; the
 *   profile then covers the child's entire lifetime.
 */
export type AttachTarget =
  | { type: 'pid'; pid: number }
  | { type: 'port'; port: number }
  | {
      type: 'spawn';
      command: string[];
      cwd?: string;
      env?: Record<string, string>;
      /** Inherit the child's stdio onto the parent. Default `true`. */
      inheritStdio?: boolean;
    };

/**
 * The kind of profile to collect.
 *
 * - `cpu`: V8 CPU sampling profile (`.cpuprofile`). Speedscope, Chrome
 *   DevTools, and VS Code all open this natively.
 * - `heap` with `mode: 'sampling'`: sampling allocation profile
 *   (`.heapprofile`). Low overhead, viewable in Speedscope and Chrome.
 * - `heap` with `mode: 'snapshot'`: full retained-heap snapshot
 *   (`.heapsnapshot`). Heavy and point-in-time; only viewable in Chrome
 *   DevTools and VS Code, NOT Speedscope.
 */
export type ProfileKind = { type: 'cpu' } | { type: 'heap'; mode: 'sampling' | 'snapshot' };

export interface ProfileOptions {
  target: AttachTarget;
  kind: ProfileKind;
  /** Inspector port to connect to / spawn the child with. Default 9229. */
  inspectorPort?: number;
  /** Stop profiling after this many milliseconds. */
  timeoutMs?: number;
  /** External cancellation. Stops profiling and (for spawn) kills the child. */
  signal?: AbortSignal;
  /** Directory to write the profile file into. Default OS tmp. */
  outDir?: string;
  /** Override the basename (extension is appended based on kind). */
  fileName?: string;
  /**
   * Sampling interval in bytes for `heap`/`sampling`. Default 32768.
   * Larger values reduce overhead at the cost of resolution.
   */
  heapSamplingIntervalBytes?: number;
  /** CPU sampling interval in microseconds (V8 default 1000). */
  cpuSamplingIntervalUs?: number;
  /** Called once attached to the inspector, with the resolved PID. */
  onAttached?: (info: { pid: number }) => void;
  /**
   * Called when the spawned target's `--inspect-wait` is released and JS
   * begins executing. Not called for `pid`/`port` targets.
   */
  onSpawnedRunning?: () => void;
}

export interface ProfileResult {
  pid: number;
  kind: ProfileKind;
  /** Absolute path to the written profile file. */
  filePath: string;
  /**
   * Serialized profile content as written to `filePath`. Returned so
   * callers (e.g. the CLI's `--report` rendering) can re-summarize
   * without re-reading and re-parsing the file.
   */
  content: string;
  /** Wall-clock start of the profile window, ms since epoch. */
  startedAt: number;
  /**
   * Wall-clock end of the profile window, ms since epoch — captured
   * the moment the profile result was read back over CDP, BEFORE the
   * child-shutdown grace window and the file write.
   */
  endedAt: number;
  /** `endedAt - startedAt`, in milliseconds. The actual profile window. */
  durationMs: number;
}

/** Output formats for the post-profile summary report. */
export type ReportFormat = 'text' | 'json' | 'markdown';
