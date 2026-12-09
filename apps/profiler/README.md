# @noemata/profiler

Attach to or spawn any Node.js process, capture a V8 CPU or heap profile, and view it in Speedscope / Chrome DevTools / VS Code — or summarize it as text, JSON, or Markdown for CI and LLM consumption.

Inspired by Elastic's [`kbn-profiler-cli`](https://github.com/elastic/kibana/blob/main/x-pack/platform/packages/shared/kbn-profiler-cli).

## Usage

```sh
node apps/profiler/src/bin/profile.ts [options]
```

Or, once installed globally:

```sh
noemata-profile [options]
```

### Target selection

| Mode                     | What it does                                                                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| _(default)_              | Lists running Node.js processes via an interactive `@clack/prompts` picker. Shows each process's PID, command, and listening TCP ports.                              |
| `--grep <filter>`        | Pre-filters the picker by substring-matching the command line.                                                                                                       |
| `--spawn -- <cmd> [...]` | Spawns the trailing command with `NODE_OPTIONS=--inspect-wait=<port>`. The profile covers the child's entire lifetime, from before any user JS runs to natural exit. |
| `--in <file>`            | Skips profiling entirely and re-summarizes an existing `.cpuprofile` / `.heapprofile`. Kind is inferred from the extension.                                          |

### Profile kinds

| Flag                                         | File            | Speedscope | Chrome DevTools | VS Code |
| -------------------------------------------- | --------------- | :--------: | :-------------: | :-----: |
| `--cpu` _(default)_                          | `.cpuprofile`   |     ✅     |       ✅        |   ✅    |
| `--heap` _(`--heap-mode=sampling`, default)_ | `.heapprofile`  |     ✅     |       ✅        |   ✅    |
| `--heap --heap-mode=snapshot`                | `.heapsnapshot` |     ❌     |       ✅        |   ✅    |

`--heap-sampling-bytes <n>` tunes the sampling interval for `--heap-mode=sampling` (default 32768). Snapshot mode is only supported against an already-running process — `--spawn` plus snapshot races the child's exit and is rejected up front.

`--cpu-sampling-us <n>` tunes the CPU sampling interval (V8 default 1000 µs). Lower it when comparing individual call frames rather than reading a flame graph: a frame costing 40 ms of a 30 s run lands ~40 samples at the default, so Poisson noise alone is ~16%. `100` gives ~10× the samples for a proportionally larger file.

### Output and viewer

| Flag                                  | Meaning                                                                                                                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--out <dir>`                         | Where to write the profile file. Default: OS tmp.                                                                                                                           |
| `--name <basename>`                   | Override the file basename. The extension is appended based on kind.                                                                                                        |
| `--viewer=speedscope\|chrome\|none`   | What to do with the file after writing. `speedscope` shells `npx speedscope`; `chrome` hands the file to `open` / `xdg-open`; `none` is best for CI. Default: `speedscope`. |
| `--report=text\|json\|markdown\|none` | Print a top-N summary alongside the file. Default: `text` on a TTY, `none` otherwise. `none` explicitly suppresses.                                                         |
| `--report-top <n>`                    | Limit the summary to N rows per section. Default 20.                                                                                                                        |
| `--report-out <path>`                 | Write the summary to a file instead of stdout.                                                                                                                              |

The summary aggregates self time / total time per call frame and per file. `total` is inclusive: it's the time (or bytes) spent in this frame OR any descendant. Wrapper frames whose own self-time is zero but whose descendants account for real work still surface — useful for tracing allocation back to the responsible call site.

### Lifecycle

| Flag                   | Meaning                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--timeout <ms>`       | Stop profiling after this many milliseconds.                                                                                                                                                                                                                                                                                                                             |
| `--inspector-port <n>` | Inspector port. Only meaningful with `--spawn`; for picker-driven attaches we use `SIGUSR1`, which always opens Node's default port 9229.                                                                                                                                                                                                                                |
| `--close-inspector`    | Connect to whatever's on `--inspector-port` and tell it to close itself (evaluates `process._debugEnd()` over CDP). Useful when a previous attach session left the socket open and a new attach reports `Inspector on port 9229 belongs to pid X, not the requested pid Y`. Skips profiling. The picker also offers to do this interactively when it detects a conflict. |

### Examples

```sh
# Pick a Node process and capture a 10s CPU profile; auto-open in Speedscope.
noemata-profile --timeout 10000

# Same, but pre-filter the picker to Noemata UI processes, take a heap allocation profile.
noemata-profile --grep noemata-app --heap

# Profile a script start-to-finish; print a Markdown report; don't auto-open.
noemata-profile --spawn --cpu --report=markdown --viewer=none \
  -- node ./src/server/start.ts --no-dev

# Re-summarize an existing profile as JSON.
noemata-profile --in ./tmp/profile.cpuprofile --report=json --report-top=30
```

## How it works

Each session:

1. **Find or spawn the target.** Picker path: try connecting to the configured inspector port first (Node leaves it listening across CDP disconnects, so a second attach to the same target usually skips signalling); otherwise send `SIGUSR1` to open it. The connected PID is then verified via `Runtime.evaluate('process.pid')`, so an unrelated process holding port 9229 throws `InspectorConflictError` instead of being silently profiled. `--spawn` path: child gets `NODE_OPTIONS=--inspect-wait=<port>` so it blocks before executing any JS.
2. **Connect over CDP.** `chrome-remote-interface` opens a WebSocket to the inspector. For `--spawn`, we then call `Runtime.runIfWaitingForDebugger()` to release the child.
3. **Capture.** `Profiler.enable() + Profiler.start()` for CPU, `HeapProfiler.startSampling()` for sampling heap, or `HeapProfiler.takeHeapSnapshot()` for snapshots.
4. **Terminate.** Whichever happens first: `--timeout` elapses, SIGINT/SIGTERM arrives, the spawned child prints "Waiting for the debugger to disconnect…", or an external `AbortSignal` fires.
5. **Read back, write, optionally summarize, optionally open.** `endedAt`/`durationMs` reflect the actual profile window — not the post-capture cleanup or file write. When the viewer is `speedscope`, we also print the exact `npx speedscope <path>` command so you can re-open after closing the tab, and add a one-line hint when the profile is ≥80% idle (Speedscope's default "Time Order" view makes the real work invisible — switch to "Left Heavy" or "Sandwich").

The `profile()` function (`./src/profiler.ts`) is also usable as a library — call it with an explicit `AttachTarget` (including `{ type: 'pid', pid }` / `{ type: 'port', port }` shapes the CLI hides) and an `AbortSignal` for clean cancellation.

## Layout

```
apps/profiler/
  src/
    bin/profile.ts            # CLI entry (#!/usr/bin/env node)
    cli.ts                    # parseArgs, picker, runCli
    profiler.ts               # orchestrator: spawn/attach → capture → finish
    types.ts                  # AttachTarget, ProfileKind, ProfileOptions, ProfileResult
    errors.ts                 # InspectorAttachError, InspectorBusyError, ProcessNotFoundError, SpawnFailedError, CancelledError, InvalidProfileOptionsError, UnsupportedPlatformError
    attach/
      cdp_client.ts           # connectCdp with retries
      find_pid.ts             # pidAtPort via lsof
      node_processes.ts       # ps + lsof -F pn  →  NodeProcessInfo[]
      spawn_inspectable.ts    # spawn(cmd) with NODE_OPTIONS=--inspect-wait
    capture/
      cpu.ts                  # idempotent stop() returns .cpuprofile JSON
      heap_sampling.ts        # idempotent stop() returns .heapprofile JSON
      heap_snapshot.ts        # idempotent capture() returns .heapsnapshot JSON
    report/
      cpu_summary.ts          # walk samples + ancestor chain → CpuSummary
      heap_summary.ts         # walk allocation tree → HeapSummary
      frame_key.ts            # shared FrameKey + (de)serialization
      v8_profile_types.ts     # V8CpuProfile, V8SamplingHeapProfile
      format.ts               # renderCpuSummary / renderHeapSummary (text|json|markdown)
    viewer/
      open.ts                 # speedscope / chrome / OS open
```

## Platform support

macOS and Linux. The interactive picker shells out to `ps` and `lsof`; the chrome viewer shells out to `open` / `xdg-open`. `--spawn` works wherever Node's `--inspect-wait` works, including Windows, but the picker mode does not.
