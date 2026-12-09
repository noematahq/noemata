import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { safeJSONParse } from '@noemata/std/safe_json_parse.ts';
import { isMissingFileError, isProcessAlive, readOptionalFile } from '../agent_session_files.ts';
import { processStartTime } from '../process_start_time.ts';

/** Returns Claude Code's configuration directory: `CLAUDE_CONFIG_DIR`, or `~/.claude`. */
export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

/**
 * Returns the session ID of a registry entry whose process is alive, or null.
 * An entry records the process start time as `ps -o lstart=` prints it. Where
 * this host reads start times in that format, a live PID with another start
 * time is a later process that reused the PID. Linux reads start times from
 * `/proc` in another unit, so only liveness is checked there.
 */
async function liveSessionId(text: string): Promise<string | null> {
  const entry = safeJSONParse(text);
  if (
    !isPlainObject(entry) ||
    typeof entry.pid !== 'number' ||
    typeof entry.sessionId !== 'string' ||
    !isProcessAlive(entry.pid)
  ) {
    return null;
  }
  if (process.platform !== 'linux' && typeof entry.procStart === 'string') {
    const started = await processStartTime(entry.pid);
    if (started !== null && started !== entry.procStart) {
      return null;
    }
  }
  return entry.sessionId;
}

/** One read per directory at a time; concurrent status polls share it. */
const inFlight = new Map<string, Promise<Set<string>>>();

/**
 * Returns the IDs of sessions held by live Claude Code processes, such as
 * Claude Desktop tabs, terminal sessions, and background sessions. Claude Code
 * writes one JSON file per process to `sessions/` under its configuration
 * directory and may leave the file after the process exits, so an entry counts
 * only while its process is alive. A print-mode turn that the panel runs
 * registers as well, and its session is reported as running before it is
 * checked here.
 */
export function interactiveClaudeSessionIds(configDir: string): Promise<Set<string>> {
  let pending = inFlight.get(configDir);
  if (pending === undefined) {
    pending = readRegistry(join(configDir, 'sessions')).finally(() => inFlight.delete(configDir));
    inFlight.set(configDir, pending);
  }
  return pending;
}

async function readRegistry(registryDir: string): Promise<Set<string>> {
  let names: string[];
  try {
    names = await readdir(registryDir);
  } catch (error) {
    if (isMissingFileError(error)) {
      return new Set();
    }
    throw error;
  }
  const ids = await Promise.all(
    names
      .filter((name) => name.endsWith('.json'))
      .map(async (name) => {
        const text = await readOptionalFile(join(registryDir, name));
        return text === null ? null : liveSessionId(text);
      }),
  );
  return new Set(ids.filter((id) => id !== null));
}
