import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ProjectPaths } from '../project/project_paths.ts';
import { CDPSession } from './cdp_session.ts';
import { launchChrome, type LaunchedChrome } from './launch_chrome.ts';

const STATE_FILE = 'screenshot-browser.json';
const PROFILE_DIR = 'screenshot-browser-profile';
const PROBE_TIMEOUT_MS = 1_000;
const STOP_TIMEOUT_MS = 2_000;
const PROFILE_REMOVE_RETRY_MS = 100;
const PROFILE_REMOVE_RETRIES = STOP_TIMEOUT_MS / PROFILE_REMOVE_RETRY_MS;

interface BrowserState {
  pid: number;
  port: number;
}

export interface ResolvedBrowser extends BrowserState {
  /** Transfer a newly launched browser to project-owned persisted state. */
  release: () => void;
  /** Stop this browser and remove the reusable state that points to it. */
  kill: () => Promise<void>;
}

/** Find a healthy browser recorded by an earlier `--keep-browser` capture. */
export async function findReusableBrowser({
  paths,
  signal,
}: {
  paths: ProjectPaths;
  signal: AbortSignal;
}): Promise<ResolvedBrowser | null> {
  const statePath = browserStatePath(paths);
  const state = await readBrowserState(statePath);
  if (state === null) {
    return null;
  }

  if (await isOwnedDebuggingBrowser(state, signal)) {
    return resolvedBrowser({
      state,
      statePath,
      profileDir: browserProfileDir(paths),
    });
  }

  // The debugging endpoint is the ownership proof. A saved PID alone may have
  // been recycled after Chrome exited, so stale state is never signalled.
  await fsp.rm(statePath, { force: true });
  await removeBrowserProfile(browserProfileDir(paths));
  return null;
}

/** Launch and record a project-scoped browser that later commands can reuse. */
export async function launchScreenshotBrowser({
  paths,
  chromePath,
  signal,
}: {
  paths: ProjectPaths;
  chromePath: string;
  signal: AbortSignal;
}): Promise<ResolvedBrowser> {
  const statePath = browserStatePath(paths);
  const profileDir = browserProfileDir(paths);
  let chrome: LaunchedChrome;
  try {
    chrome = await launchChrome({ chromePath, userDataDir: profileDir, signal });
  } catch (error) {
    await removeBrowserProfile(profileDir);
    throw error;
  }
  const state: BrowserState = { pid: chrome.pid, port: chrome.port };
  try {
    await fsp.mkdir(paths.runDir, { recursive: true });
    await fsp.writeFile(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch (error) {
    await chrome.kill();
    await removeBrowserProfile(profileDir);
    throw error;
  }

  return resolvedBrowser({
    state,
    statePath,
    profileDir,
    launchedKill: chrome.kill,
    launchedRelease: chrome.release,
  });
}

function resolvedBrowser({
  state,
  statePath,
  profileDir,
  launchedKill,
  launchedRelease,
}: {
  state: BrowserState;
  statePath: string;
  profileDir: string;
  launchedKill?: () => Promise<void>;
  launchedRelease?: () => void;
}): ResolvedBrowser {
  let killed = false;
  return {
    ...state,
    release: () => launchedRelease?.(),
    kill: async () => {
      if (killed) {
        return;
      }
      killed = true;
      if (launchedKill) {
        await launchedKill();
      } else {
        await closeOwnedDebuggingBrowser(state);
      }
      if (await deleteMatchingState(statePath, state)) {
        await removeBrowserProfile(profileDir);
      }
    },
  };
}

interface BrowserProcessInfo {
  type: string;
  id: number;
}

async function isOwnedDebuggingBrowser(state: BrowserState, signal: AbortSignal): Promise<boolean> {
  const timeoutSignal = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  let session: CDPSession | null = null;
  try {
    const probeSignal = AbortSignal.any([signal, timeoutSignal]);
    session = await CDPSession.connectBrowser(state.port, probeSignal);
    const { processInfo } = await session.send<{ processInfo: BrowserProcessInfo[] }>(
      'SystemInfo.getProcessInfo',
      {},
      probeSignal,
    );
    return processInfo.some((process) => process.type === 'browser' && process.id === state.pid);
  } catch {
    if (signal.aborted) {
      signal.throwIfAborted();
    }
    return false;
  } finally {
    session?.close();
  }
}

async function closeOwnedDebuggingBrowser(state: BrowserState): Promise<void> {
  const signal = AbortSignal.timeout(STOP_TIMEOUT_MS);
  let session: CDPSession | null = null;
  try {
    session = await CDPSession.connectBrowser(state.port, signal);
    const { processInfo } = await session.send<{ processInfo: BrowserProcessInfo[] }>(
      'SystemInfo.getProcessInfo',
      {},
      signal,
    );
    if (processInfo.some((process) => process.type === 'browser' && process.id === state.pid)) {
      await session.send('Browser.close', {}, signal);
    }
  } catch {
    // An exited browser already satisfies cleanup. Leave a mismatched or
    // unresponsive endpoint open because the saved PID does not prove ownership.
  } finally {
    session?.close();
  }
}

async function readBrowserState(statePath: string): Promise<BrowserState | null> {
  let raw: string;
  try {
    raw = await fsp.readFile(statePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<BrowserState>;
    const { pid, port } = parsed;
    return typeof pid === 'number' &&
      Number.isInteger(pid) &&
      typeof port === 'number' &&
      Number.isInteger(port)
      ? { pid, port }
      : null;
  } catch {
    return null;
  }
}

async function deleteMatchingState(statePath: string, expected: BrowserState): Promise<boolean> {
  const current = await readBrowserState(statePath);
  if (current?.pid === expected.pid && current.port === expected.port) {
    await fsp.rm(statePath, { force: true });
    return true;
  }
  return false;
}

async function removeBrowserProfile(profileDir: string): Promise<void> {
  // `Browser.close` replies before every child has finished flushing profile
  // files. Node retries transient ENOTEMPTY/EBUSY failures for this bounded span.
  await fsp.rm(profileDir, {
    recursive: true,
    force: true,
    maxRetries: PROFILE_REMOVE_RETRIES,
    retryDelay: PROFILE_REMOVE_RETRY_MS,
  });
}

export function browserStatePath(paths: ProjectPaths): string {
  return path.join(paths.runDir, STATE_FILE);
}

function browserProfileDir(paths: ProjectPaths): string {
  return path.join(paths.stateDir, PROFILE_DIR);
}
