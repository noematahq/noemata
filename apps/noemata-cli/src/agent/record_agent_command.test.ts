import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentActivityFile } from '@noemata/noemata-api/api/agent/agent_activity.ts';
import {
  agentImagesDir,
  agentSessionDir,
  agentTurnFiles,
} from '@noemata/noemata-api/api/agent/agent_session_files.ts';
import { recordAgentCommand, recordAgentCommandImage } from './record_agent_command.ts';

const SESSION_ID = '11111111-2222-4333-8444-555555555555';

describe('recordAgentCommand', () => {
  let projectDir: string;
  let sessionDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'record-agent-command-'));
    sessionDir = agentSessionDir(projectDir, SESSION_ID);
    await mkdir(sessionDir, { recursive: true });
    vi.stubEnv('NOEMATA_PROJECT_DIR', projectDir);
    vi.stubEnv('NOEMATA_AGENT_SESSION_ID', SESSION_ID);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(projectDir, { recursive: true, force: true });
  });

  /** Returns the activity log entries without their times and command IDs. */
  async function entries(): Promise<unknown[]> {
    const text = await readFile(agentActivityFile(sessionDir), 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const { at: _at, command, ...entry } = JSON.parse(line);
        const { id: _id, duration_ms: durationMs, ...rest } = command;
        return { ...entry, command: { ...rest, timed: durationMs !== null } };
      });
  }

  it('records the command at its start and at process exit', async () => {
    await writeFile(agentTurnFiles(sessionDir, 1).events, 'earlier turn\n');
    await writeFile(agentTurnFiles(sessionDir, 2).events, '12345');
    const exitListeners = process.listeners('exit');

    await recordAgentCommand(['run', 'services/checkout']);
    const [onExit] = process.listeners('exit').filter((it) => !exitListeners.includes(it));
    process.removeListener('exit', onExit!);
    onExit!(3);

    const command = { argv: ['run', 'services/checkout'] };
    expect(await entries()).toEqual([
      { turn: 2, events_offset: 5, command: { ...command, exit_code: null, timed: false } },
      { turn: 2, events_offset: 5, command: { ...command, exit_code: 3, timed: true } },
    ]);
  });

  it("copies the command's screenshot into the session and records it at process exit", async () => {
    await writeFile(agentTurnFiles(sessionDir, 1).events, '');
    const written = join(projectDir, 'checkout.png');
    await writeFile(written, 'png bytes');
    const exitListeners = process.listeners('exit');

    await recordAgentCommand(['screenshot', 'services/checkout']);
    await recordAgentCommandImage({ name: 'checkout.png', media_type: 'image/png', path: written });
    const [onExit] = process.listeners('exit').filter((it) => !exitListeners.includes(it));
    process.removeListener('exit', onExit!);
    onExit!(0);

    const [name] = await readdir(agentImagesDir(sessionDir));
    const image = {
      name: 'checkout.png',
      media_type: 'image/png',
      path: join(agentImagesDir(sessionDir), name!),
    };
    const command = { argv: ['screenshot', 'services/checkout'] };
    expect(await entries()).toEqual([
      { turn: 1, events_offset: 0, command: { ...command, exit_code: null, timed: false } },
      { turn: 1, events_offset: 0, command: { ...command, exit_code: 0, timed: true, image } },
    ]);
    // The copy keeps its bytes when the command's file is written again.
    await writeFile(written, 'next screenshot');
    expect(await readFile(image.path, 'utf8')).toBe('png bytes');
  });

  it('records nothing for a session without a turn or with an invalid ID', async () => {
    await recordAgentCommand(['run']);
    vi.stubEnv('NOEMATA_AGENT_SESSION_ID', '../outside');
    await recordAgentCommand(['run']);

    expect(await entries()).toEqual([]);
  });
});
