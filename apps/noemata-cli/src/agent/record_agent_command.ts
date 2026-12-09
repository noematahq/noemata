import { randomUUID } from 'node:crypto';
import { appendFileSync, statSync } from 'node:fs';
import { copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { resolveServerProjectDir } from '@noemata/app-config/config_files.ts';
import {
  agentActivityFile,
  NOEMATA_AGENT_SESSION_ID_ENV,
  serializeAgentActivity,
} from '@noemata/noemata-api/api/agent/agent_activity.ts';
import {
  agentImageFile,
  agentImagesDir,
  agentSessionDir,
  isAgentUUID,
  latestAgentTurn,
} from '@noemata/noemata-api/api/agent/agent_session_files.ts';
import type { AgentImage } from '@noemata/specs/api/agent/agent_image.ts';

/** Session directory for the command recorded by this process. */
let recordedSessionDir: string | undefined;

/** Image metadata for this command's exit entry. */
let commandImage: AgentImage | undefined;

/**
 * Copies `image` into the recorded command's session and adds it to the
 * activity entry written at process exit. Returns without copying when this
 * process records no command.
 */
export async function recordAgentCommandImage(image: AgentImage): Promise<void> {
  if (recordedSessionDir === undefined) {
    return;
  }
  const path = resolve(agentImageFile(recordedSessionDir, randomUUID(), image.media_type));
  try {
    await mkdir(agentImagesDir(recordedSessionDir), { recursive: true });
    await copyFile(image.path, path);
  } catch {
    // The command's own work does not depend on the activity log.
    return;
  }
  commandImage = { ...image, path };
}

/**
 * Records the command in the activity log of the session named by
 * `NOEMATA_AGENT_SESSION_ID` at start and process exit. The agent panel shows
 * the command under the tool call that ran it.
 *
 * Records nothing when the session ID is invalid or no turn exists. Looks up
 * the session in `NOEMATA_PROJECT_DIR`, or in the current directory when that
 * variable is unset.
 */
export async function recordAgentCommand(argv: readonly string[]): Promise<void> {
  const sessionId = process.env[NOEMATA_AGENT_SESSION_ID_ENV];
  if (sessionId === undefined || !isAgentUUID(sessionId)) {
    return;
  }
  const sessionDir = agentSessionDir(resolveServerProjectDir(), sessionId);
  const turn = await latestAgentTurn(sessionDir);
  if (turn === null) {
    return;
  }
  let eventsOffset: number;
  try {
    eventsOffset = statSync(turn.events).size;
  } catch {
    return;
  }
  recordedSessionDir = sessionDir;
  const startedAt = Date.now();
  const file = agentActivityFile(sessionDir);
  const id = randomUUID();
  const append = (at: number, exitCode: number | null): void => {
    try {
      appendFileSync(
        file,
        serializeAgentActivity({
          at,
          turn: turn.index,
          events_offset: eventsOffset,
          command: {
            id,
            argv: [...argv],
            exit_code: exitCode,
            duration_ms: exitCode === null ? null : at - startedAt,
            image: commandImage,
          },
        }),
      );
    } catch {
      // The command's own work does not depend on the activity log.
    }
  };
  append(startedAt, null);
  process.once('exit', (exitCode) => append(Date.now(), exitCode));
}
