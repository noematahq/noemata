import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { processStartTime } from '../process_start_time.ts';
import { interactiveClaudeSessionIds } from './claude_code_session_registry.ts';

/** A PID that no process has: the maximum Linux PID plus one. */
const DEAD_PID = 4194305;

describe('interactiveClaudeSessionIds', () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'claude-config-'));
    await mkdir(join(configDir, 'sessions'));
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  it('reports sessions whose process is alive and started when the entry says', async () => {
    const write = (name: string, value: unknown) =>
      writeFile(
        join(configDir, 'sessions', name),
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    const started = await processStartTime(process.pid);
    await write('1.json', { pid: process.pid, sessionId: 'alive', kind: 'interactive' });
    await write('2.json', { pid: DEAD_PID, sessionId: 'ended', kind: 'interactive' });
    await write('3.json', { pid: process.pid, sessionId: 'background', kind: 'background' });
    await write('4.json', '{ not json');
    await write('5.json', { pid: 'x', sessionId: 'bad' });
    await write('6.key', 'ignored');
    await write('7.json', { pid: process.pid, sessionId: 'same-start', procStart: started });
    await write('8.json', {
      pid: process.pid,
      sessionId: 'reused-pid',
      procStart: 'Mon Jan  1 00:00:00 2024',
    });
    const expected = new Set(['alive', 'background', 'same-start']);
    // Linux checks liveness only, so the entry with another start time counts there.
    if (process.platform === 'linux') {
      expected.add('reused-pid');
    }
    expect(await interactiveClaudeSessionIds(configDir)).toEqual(expected);
  });

  it('reports nothing when the registry directory is missing', async () => {
    expect(await interactiveClaudeSessionIds(join(configDir, 'missing'))).toEqual(new Set());
  });
});
