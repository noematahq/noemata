import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getProjectPaths } from '../project/project_paths.ts';
import {
  browserStatePath,
  findReusableBrowser,
  launchScreenshotBrowser,
} from './resolve_browser.ts';

const mocks = vi.hoisted(() => ({
  connectBrowser: vi.fn(),
  launchChrome: vi.fn(),
}));

vi.mock('./cdp_session.ts', () => ({
  CDPSession: { connectBrowser: mocks.connectBrowser },
}));
vi.mock('./launch_chrome.ts', () => ({ launchChrome: mocks.launchChrome }));

let projectDir: string;

beforeEach(async () => {
  vi.clearAllMocks();
  projectDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'screenshot-browser-'));
});

afterEach(async () => {
  await fsp.rm(projectDir, { recursive: true, force: true });
});

function paths() {
  return getProjectPaths({
    name: 'test',
    dir: projectDir,
    config: {},
    local: {},
    worktreeName: null,
  });
}

async function writeState(state: { pid: number; port: number }): Promise<void> {
  await fsp.mkdir(paths().runDir, { recursive: true });
  await fsp.writeFile(browserStatePath(paths()), JSON.stringify(state), 'utf8');
}

describe('screenshot browser lifecycle', () => {
  it('returns no browser when the project has no saved state', async () => {
    await expect(
      findReusableBrowser({ paths: paths(), signal: new AbortController().signal }),
    ).resolves.toBeNull();
    expect(mocks.connectBrowser).not.toHaveBeenCalled();
  });

  it('reuses an owned debugging endpoint and closes it through CDP', async () => {
    await writeState({ pid: 123, port: 9222 });
    const profileDir = path.join(paths().stateDir, 'screenshot-browser-profile');
    await fsp.mkdir(profileDir, { recursive: true });
    await fsp.writeFile(path.join(profileDir, 'marker'), 'kept', 'utf8');
    const send = vi.fn(async (method: string) =>
      method === 'SystemInfo.getProcessInfo'
        ? { processInfo: [{ type: 'browser', id: 123, cpuTime: 1 }] }
        : {},
    );
    mocks.connectBrowser.mockResolvedValue({ send, close: vi.fn() });

    const browser = await findReusableBrowser({
      paths: paths(),
      signal: new AbortController().signal,
    });

    expect(browser).toMatchObject({ pid: 123, port: 9222 });
    expect(mocks.connectBrowser).toHaveBeenCalledWith(9222, expect.any(AbortSignal));

    if (browser === null) {
      throw new Error('Expected a reusable browser');
    }

    await browser.kill();
    expect(send).toHaveBeenCalledWith('Browser.close', {}, expect.any(AbortSignal));
    await expect(fsp.readFile(browserStatePath(paths()))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fsp.stat(profileDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not close a debugging browser whose process id does not match', async () => {
    await writeState({ pid: 123, port: 9222 });
    const send = vi.fn().mockResolvedValue({
      processInfo: [{ type: 'browser', id: 999, cpuTime: 1 }],
    });
    mocks.connectBrowser.mockResolvedValue({ send, close: vi.fn() });

    await expect(
      findReusableBrowser({ paths: paths(), signal: new AbortController().signal }),
    ).resolves.toBeNull();
    expect(send).not.toHaveBeenCalledWith('Browser.close', expect.anything(), expect.anything());
    await expect(fsp.readFile(browserStatePath(paths()))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('records a launched browser and uses its launcher-owned cleanup', async () => {
    const launchedKill = vi.fn().mockResolvedValue(undefined);
    const release = vi.fn();
    mocks.launchChrome.mockResolvedValue({
      pid: 456,
      port: 9333,
      release,
      kill: launchedKill,
    });

    const browser = await launchScreenshotBrowser({
      paths: paths(),
      chromePath: '/Applications/Chrome',
      signal: new AbortController().signal,
    });

    expect(browser).toMatchObject({ pid: 456, port: 9333 });
    expect(mocks.launchChrome).toHaveBeenCalledWith({
      chromePath: '/Applications/Chrome',
      userDataDir: path.join(paths().stateDir, 'screenshot-browser-profile'),
      signal: expect.any(AbortSignal),
    });
    await expect(fsp.readFile(browserStatePath(paths()), 'utf8')).resolves.toContain('"pid": 456');

    browser.release();
    expect(release).toHaveBeenCalledOnce();
    await browser.kill();
    expect(launchedKill).toHaveBeenCalledOnce();
    expect(mocks.connectBrowser).not.toHaveBeenCalled();
  });
});
