import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { processStartTime, processStartTimeSync, startTimeFromStat } from './process_start_time.ts';

describe('processStartTime', () => {
  it('returns a stable token for a live process', async () => {
    const token = await processStartTime(process.pid);

    expect(token).toEqual(expect.any(String));
    expect(await processStartTime(process.pid)).toBe(token);
    expect(processStartTimeSync(process.pid)).toBe(token);
  });

  it('returns null for an ended process', async () => {
    const child = spawn(process.execPath, ['-e', '']);
    const pid = child.pid!;
    await once(child, 'exit');

    expect(await processStartTime(pid)).toBeNull();
    expect(processStartTimeSync(pid)).toBeNull();
  });
});

describe('startTimeFromStat', () => {
  it('parses field 22 when the command name contains spaces and parentheses', () => {
    const stat =
      '4321 (node (agent) x) S 1 4321 4321 0 -1 4194560 100 0 0 0 5 3 0 0 20 0 1 0 987654 1000 200';

    expect(startTimeFromStat(stat)).toBe('987654');
  });
});
