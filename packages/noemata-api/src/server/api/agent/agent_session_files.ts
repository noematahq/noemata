import { access, readdir, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { NOEMATA_DIR } from '@noemata/cwd/file_store/consts';
import {
  AGENT_IMAGE_MEDIA_TYPES,
  type AgentImage,
  type AgentImageMediaType,
  type AgentImageRef,
} from '@noemata/specs/api/agent/agent_image.ts';
import type { AgentEvent } from '@noemata/specs/api/agent/agent_events.ts';
import type { AgentLineParser } from './agent_turn_adapter.ts';
import { processStartTime, processStartTimeSync } from './process_start_time.ts';

/** Agent panel state directory, relative to the project directory. */
const AGENT_DIR = join(NOEMATA_DIR, 'agent');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Returns whether `value` is a UUID. Session and message IDs name files, so
 * only UUIDs are accepted.
 */
export function isAgentUUID(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** Returns the directory containing the session directories. */
function agentSessionsDir(projectDir: string): string {
  return join(projectDir, AGENT_DIR, 'sessions');
}

/** Returns the directory that stores one session's turn files. */
export function agentSessionDir(projectDir: string, sessionId: string): string {
  return join(agentSessionsDir(projectDir), sessionId);
}

/** Returns UUID session IDs from the agent's sessions directory. */
export async function listAgentSessionIds(projectDir: string): Promise<string[]> {
  const names = await readdir(agentSessionsDir(projectDir)).catch(() => []);
  return names.filter(isAgentUUID);
}

/** Returns the directory that stores a session's queued messages. */
export function agentQueueDir(sessionDir: string): string {
  return join(sessionDir, 'queue');
}

/** Returns the queue file for a message. */
export function agentQueuedMessageFile(sessionDir: string, messageId: string): string {
  return join(agentQueueDir(sessionDir), `${messageId}.json`);
}

const IMAGE_EXTENSIONS: Record<AgentImageMediaType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/** Returns the directory for images attached to a session's prompts. */
export function agentImagesDir(sessionDir: string): string {
  return join(sessionDir, 'images');
}

/** Returns the file for one stored image. */
export function agentImageFile(
  sessionDir: string,
  imageId: string,
  mediaType: AgentImageMediaType,
): string {
  return join(agentImagesDir(sessionDir), `${imageId}.${IMAGE_EXTENSIONS[mediaType]}`);
}

/** Returns a reference to `image` with its stored file name as the ID. */
export function agentImageRef({ name, media_type, path }: AgentImage): AgentImageRef {
  return { id: basename(path, extname(path)), name, media_type };
}

/** Returns the session image file for `imageId`, or `null` when none matches. */
export async function findAgentImageFile(
  sessionDir: string,
  imageId: string,
): Promise<{ path: string; media_type: AgentImageMediaType } | null> {
  const files = AGENT_IMAGE_MEDIA_TYPES.map((media_type) => ({
    path: agentImageFile(sessionDir, imageId, media_type),
    media_type,
  }));
  const found = await Promise.all(files.map((file) => exists(file.path)));
  return files.find((_, index) => found[index]) ?? null;
}

/** Returns the marker file for a session ID created by the panel. */
export function agentCreatedFile(sessionDir: string): string {
  return join(sessionDir, 'created');
}

/** Returns the file that holds a title the agent has not stored yet. */
export function agentPendingTitleFile(sessionDir: string): string {
  return join(sessionDir, 'title');
}

/** The files of one turn of a session. */
export interface AgentTurnFiles {
  /** Position of the turn in its session, starting at 1. */
  index: number;
  /** The output of the turn's process, one JSON message per line. */
  events: string;
  /** Message data for this turn. */
  message: string;
  /** The input that the turn's process reads from stdin. */
  input: string;
  /** The PID of the turn's process. */
  pid: string;
  /** Present when the user stopped the turn. */
  stopped: string;
  /** The ID of the snapshot tree that holds the draft files at the start of the turn. */
  before: string;
  /** The ID of the snapshot tree that holds the draft files after the turn ended. */
  after: string;
}

export function agentTurnFiles(sessionDir: string, index: number): AgentTurnFiles {
  const base = join(sessionDir, `turn-${String(index).padStart(6, '0')}`);
  return {
    index,
    events: `${base}.jsonl`,
    message: `${base}.message.json`,
    input: `${base}.input.jsonl`,
    pid: `${base}.pid`,
    stopped: `${base}.stopped`,
    before: `${base}.before`,
    after: `${base}.after`,
  };
}

/** Returns the latest turn's files, or null when the session has no turns. */
export async function latestAgentTurn(sessionDir: string): Promise<AgentTurnFiles | null> {
  const names = await readdir(sessionDir).catch(() => []);
  let latest = 0;
  for (const name of names) {
    // A turn whose process never started has a message file and no events file.
    const match = /^turn-(\d+)\.(?:jsonl|message\.json)$/.exec(name);
    if (match) {
      latest = Math.max(latest, Number(match[1]));
    }
  }
  return latest === 0 ? null : agentTurnFiles(sessionDir, latest);
}

/**
 * - `running`: the turn's process is alive.
 * - `finished`: the process wrote a result.
 * - `stopped`: the user stopped the turn.
 * - `interrupted`: the process ended without a result.
 */
export type AgentTurnState = 'running' | 'finished' | 'stopped' | 'interrupted';

/** Returns whether a file or directory exists at `path`. */
export async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** Reads a file as text, or returns null when the file does not exist. */
export async function readOptionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }
    throw error;
  }
}

/** Whether `error` reports that a file does not exist. */
export function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** PID and start-time token recorded for a turn process. */
interface TurnProcess {
  pid: number;
  /** Start-time token, or `null` if unavailable when the process started. */
  started: string | null;
}

/** Serializes a process ID and start-time token for a turn's PID file. */
export function serializeTurnProcess(pid: number): string {
  const recorded: TurnProcess = { pid, started: processStartTimeSync(pid) };
  return JSON.stringify(recorded);
}

function parseTurnProcess(text: string | null): TurnProcess | null {
  if (text === null) {
    return null;
  }
  const value: unknown = JSON.parse(text);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('pid' in value) ||
    typeof value.pid !== 'number' ||
    !Number.isInteger(value.pid) ||
    value.pid <= 0 ||
    !('started' in value) ||
    (typeof value.started !== 'string' && value.started !== null)
  ) {
    return null;
  }
  return { pid: value.pid, started: value.started };
}

/** Whether a process with `pid` exists. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns the turn process PID when that process is alive, or null. A process
 * with the recorded PID and another start time is a later process, and the
 * turn's process has ended. Each call compares the start times; a caller that
 * polls keeps the returned PID and polls {@link isProcessAlive}.
 */
export async function runningTurnPID(turn: AgentTurnFiles): Promise<number | null> {
  const recorded = parseTurnProcess(await readOptionalFile(turn.pid));
  if (recorded === null || !isProcessAlive(recorded.pid)) {
    return null;
  }
  if (recorded.started !== null && (await processStartTime(recorded.pid)) !== recorded.started) {
    return null;
  }
  return recorded.pid;
}

/** Returns the events that a turn's process has written, in order. */
export async function readTurnEvents(
  turn: AgentTurnFiles,
  parseLine: AgentLineParser,
): Promise<AgentEvent[]> {
  const output = await readOptionalFile(turn.events);
  return output === null ? [] : output.split('\n').flatMap(parseLine);
}

/** Returns the state that the output files record for a turn whose process has ended. */
export async function readEndedTurnState(
  turn: AgentTurnFiles,
  parseLine: AgentLineParser,
): Promise<Exclude<AgentTurnState, 'running'>> {
  const [events, stopped] = await Promise.all([
    readTurnEvents(turn, parseLine),
    readOptionalFile(turn.stopped),
  ]);
  if (events.some((event) => 'result' in event)) {
    return 'finished';
  }
  return stopped === null ? 'interrupted' : 'stopped';
}
