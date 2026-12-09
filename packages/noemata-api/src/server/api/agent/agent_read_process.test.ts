import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAbortError } from '@noemata/std/abort.ts';
import { AgentReadError } from './agent_read_errors.ts';
import { AgentReadProcess } from './agent_read_process.ts';

const FAKE_READS = new URL('./testing/fake_agent_reads.ts', import.meta.url);

describe('AgentReadProcess', () => {
  let cwd: string;
  let reads: AgentReadProcess;
  let lifetime: AbortController;

  beforeEach(async () => {
    lifetime = new AbortController();
    cwd = await mkdtemp(join(tmpdir(), 'agent-read-'));
    reads = new AgentReadProcess(FAKE_READS, {
      provider: 'claude_code',
      projectDir: cwd,
      config: {},
      cwd,
    });
  });

  afterEach(async () => {
    lifetime.abort();
    await rm(cwd, { recursive: true, force: true });
  });

  it('returns the value that the read process writes', async () => {
    const sessions = [{ id: 'sess-a', title: 'A', last_modified: 1 }];
    await writeFile(join(cwd, 'reads.json'), JSON.stringify({ list_sessions: sessions }));

    expect(await reads.listSessions(lifetime.signal)).toEqual(sessions);
    expect(JSON.parse(await readFile(join(cwd, 'last-read.json'), 'utf8'))).toEqual({
      provider: 'claude_code',
      project_dir: cwd,
      cwd,
      executable_path: null,
      read: { list_sessions: {} },
    });
  });

  it('dispatches a real read process to the configured provider', async () => {
    const realReads = new AgentReadProcess(new URL('./agent_reads.ts', import.meta.url), {
      provider: 'claude_code',
      projectDir: cwd,
      config: {},
      cwd,
    });
    expect(await realReads.listSessions(lifetime.signal)).toEqual([]);
  });

  it('rejects with the output of a read process that writes no response', async () => {
    // The fake read process fails without `reads.json`.
    const error = await reads.listSessions(lifetime.signal).catch((caught: unknown) => caught);

    expect(AgentReadError.is(error)).toBe(true);
    expect(String(error)).toContain('reads.json');
  });

  it('rejects with an abort error when its signal has aborted', async () => {
    const error = await reads.listSessions(AbortSignal.abort()).catch((caught: unknown) => caught);

    expect(isAbortError(error)).toBe(true);
  });
});
