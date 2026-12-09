import { describe, expect, it } from 'vitest';
import { Monitor } from './monitor.ts';
import { isAlive } from './pid_helpers.ts';

interface MonitorEvents {
  spawns: number;
  exits: Array<{ code: number | null; signal: NodeJS.Signals | null }>;
  crashed: boolean;
  stopped: boolean;
  stdout: string;
  stderr: string;
  warns: string[];
}

function captureEvents(monitor: Monitor): MonitorEvents {
  const events: MonitorEvents = {
    spawns: 0,
    exits: [],
    crashed: false,
    stopped: false,
    stdout: '',
    stderr: '',
    warns: [],
  };
  monitor.on('spawn', () => {
    events.spawns += 1;
  });
  monitor.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    events.exits.push({ code, signal });
  });
  monitor.on('crash', () => {
    events.crashed = true;
  });
  monitor.on('stop', () => {
    events.stopped = true;
  });
  monitor.on('stdout', (chunk: Buffer) => {
    events.stdout += chunk.toString('utf-8');
  });
  monitor.on('stderr', (chunk: Buffer) => {
    events.stderr += chunk.toString('utf-8');
  });
  monitor.on('warn', (err: Error) => {
    events.warns.push(err.message);
  });
  return events;
}

function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = (): void => {
      if (condition()) {
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`waitFor timed out after ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, 10);
    };
    check();
  });
}

describe('Monitor', () => {
  it('spawns a child and forwards stdout', async () => {
    const monitor = new Monitor({
      command: ['node', '-e', 'process.stdout.write("hello"); process.exit(0)'],
      sleep: [10],
      maxRestarts: 0,
      killTimeoutMs: 1000,
    });
    const events = captureEvents(monitor);

    monitor.start();
    await waitFor(() => events.crashed);

    expect(events.spawns).toBe(1);
    expect(events.stdout).toBe('hello');
    expect(events.exits).toEqual([{ code: 0, signal: null }]);
  });

  it('restarts on exit up to maxRestarts and then crashes', async () => {
    const monitor = new Monitor({
      command: ['node', '-e', 'process.exit(1)'],
      sleep: [10],
      maxRestarts: 2,
      killTimeoutMs: 1000,
    });
    const events = captureEvents(monitor);

    monitor.start();
    await waitFor(() => events.crashed);

    // Initial spawn + 2 restarts = 3 spawns; 3 exits before crash.
    expect(events.spawns).toBe(3);
    expect(events.exits.length).toBe(3);
    expect(events.crashed).toBe(true);
  });

  it('stop() terminates a running child and resolves', async () => {
    const monitor = new Monitor({
      command: ['node', '-e', 'setInterval(() => {}, 1000)'],
      sleep: [10],
      maxRestarts: -1,
      killTimeoutMs: 1000,
    });
    const events = captureEvents(monitor);

    monitor.start();
    await waitFor(() => events.spawns === 1);

    await monitor.stop();

    expect(events.stopped).toBe(true);
    expect(monitor.getState()).toBe('stopped');
    expect(events.exits.length).toBe(1);
  });

  it('stop() during the backoff sleep cancels the next spawn', async () => {
    const monitor = new Monitor({
      command: ['node', '-e', 'process.exit(0)'],
      sleep: [500],
      maxRestarts: -1,
      killTimeoutMs: 1000,
    });
    const events = captureEvents(monitor);

    monitor.start();
    // Wait for the first exit to put us into 'sleeping'.
    await waitFor(() => events.exits.length === 1);
    expect(monitor.getState()).toBe('sleeping');

    await monitor.stop();

    expect(events.spawns).toBe(1);
    expect(monitor.getState()).toBe('stopped');
  });

  it('stop() is idempotent', async () => {
    const monitor = new Monitor({
      command: ['node', '-e', 'setInterval(() => {}, 1000)'],
      sleep: [10],
      maxRestarts: -1,
      killTimeoutMs: 1000,
    });
    const events = captureEvents(monitor);

    monitor.start();
    await waitFor(() => events.spawns === 1);

    await Promise.all([monitor.stop(), monitor.stop(), monitor.stop()]);

    expect(monitor.getState()).toBe('stopped');
    expect(events.exits.length).toBe(1);
  });

  it('escalates to SIGKILL when the child ignores SIGTERM', async () => {
    // Trap SIGTERM and keep running; only SIGKILL will end us. We
    // print "ready" *after* registering the handler so the test can
    // synchronize and avoid racing the handler registration.
    const monitor = new Monitor({
      command: [
        'node',
        '-e',
        "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 60000)",
      ],
      sleep: [10],
      maxRestarts: -1,
      killTimeoutMs: 250,
    });
    const events = captureEvents(monitor);

    monitor.start();
    await waitFor(() => events.stdout.includes('ready'));

    const startedAt = Date.now();
    await monitor.stop();
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeGreaterThanOrEqual(200);
    expect(events.exits[0]?.signal).toBe('SIGKILL');
  });

  it('detached stop() reaps a grandchild that outlives the lead child', async () => {
    // The lead child spawns a grandchild in its own (the lead's) process
    // group, then exits the instant it gets SIGTERM. The grandchild traps
    // SIGTERM and would survive a lead-only kill — only the group SIGKILL
    // sweep in finishStop() takes it down. Without `detached`, this leaks.
    const monitor = new Monitor({
      command: [
        'node',
        '-e',
        "const cp=require('child_process');" +
          "const gc=cp.spawn(process.execPath,['-e',\"process.on('SIGTERM',()=>{});setInterval(()=>{},1e9)\"],{stdio:'ignore'});" +
          "process.on('SIGTERM',()=>process.exit(0));" +
          "process.stdout.write('gc:'+gc.pid+'\\n');" +
          'setInterval(()=>{},1e9);',
      ],
      sleep: [10],
      maxRestarts: -1,
      killTimeoutMs: 2000,
      detached: true,
    });
    const events = captureEvents(monitor);

    monitor.start();
    await waitFor(() => /gc:\d+/.test(events.stdout));
    const gcPid = Number(/gc:(\d+)/.exec(events.stdout)![1]);
    expect(isAlive(gcPid)).toBe(true);

    await monitor.stop();
    await waitFor(() => !isAlive(gcPid));

    expect(isAlive(gcPid)).toBe(false);
    expect(monitor.getState()).toBe('stopped');
  });

  it('detached: sweeps the group when the lead child crashes (no stop() call)', async () => {
    // The lead spawns a SIGTERM-ignoring grandchild in its own group, then
    // exits on its own. With maxRestarts:0 the monitor goes to 'crashed'
    // with no stop() ever called — the group sweep must fire on the exit
    // itself, or the grandchild leaks (the original groupSweepPid scheme
    // only swept on the stop() path and missed this).
    const monitor = new Monitor({
      command: [
        'node',
        '-e',
        "const cp=require('child_process');" +
          "const gc=cp.spawn(process.execPath,['-e',\"process.on('SIGTERM',()=>{});setInterval(()=>{},1e9)\"],{stdio:'ignore'});" +
          "process.stdout.write('gc:'+gc.pid+'\\n');" +
          'setTimeout(() => process.exit(0), 50);',
      ],
      sleep: [10],
      maxRestarts: 0,
      killTimeoutMs: 1000,
      detached: true,
    });
    const events = captureEvents(monitor);

    monitor.start();
    await waitFor(() => /gc:\d+/.test(events.stdout));
    const gcPid = Number(/gc:(\d+)/.exec(events.stdout)![1]);

    await waitFor(() => events.crashed);
    await waitFor(() => !isAlive(gcPid));

    expect(isAlive(gcPid)).toBe(false);
  });

  it('emits warn and never spawn when the binary does not exist', async () => {
    const monitor = new Monitor({
      command: ['/this/does/not/exist'],
      sleep: [10],
      maxRestarts: 0,
      killTimeoutMs: 250,
    });
    const events = captureEvents(monitor);

    monitor.start();
    await waitFor(() => events.crashed);

    expect(events.spawns).toBe(0);
    expect(events.warns.length).toBeGreaterThanOrEqual(1);
  });
});
