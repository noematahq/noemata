import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as clack from '@clack/prompts';
import { execa } from 'execa';
import { ChromeNotFoundError } from './screenshot_errors.ts';

/**
 * Where a Chrome we install ourselves lives — user-wide, beside the other
 * binaries the CLI provisions (`~/.noemata/bin`), so a second project reuses
 * one download.
 */
const BROWSER_CACHE_DIR = path.join(os.homedir(), '.noemata', 'browsers');

/** The install `npx` runs on consent, and the release channel it pins. */
const CHROME_INSTALL_SPEC = 'chrome@stable';

/**
 * Resolve a Chrome to drive, in the order that costs the user least:
 *
 * 1. `--browser` / `NOEMATA_CHROME`, when the caller pinned one.
 * 2. A system Chrome / Chromium / Edge, found by `chrome-launcher`.
 * 3. A Chrome for Testing we installed on an earlier run.
 * 4. A fresh Chrome for Testing download — only with the user's consent, and
 *    only when there is a user to ask.
 */
export async function resolveChromePath({
  explicitPath,
  interactive,
  signal,
}: {
  explicitPath: string | undefined;
  interactive: boolean;
  signal: AbortSignal;
}): Promise<string> {
  if (explicitPath !== undefined) {
    return explicitPath;
  }

  // Loaded lazily, so no other command pays to parse it.
  const { Launcher } = await import('chrome-launcher');
  const installed = Launcher.getFirstInstallation();
  if (installed !== undefined) {
    return installed;
  }

  const cached = await findCachedChrome();
  if (cached !== null) {
    return cached;
  }

  if (!interactive) {
    throw new ChromeNotFoundError(
      'No Chrome, Chromium or Edge found, and there is no terminal to ask for consent to install one. ' +
        `Install Chrome, run \`npx @puppeteer/browsers install ${CHROME_INSTALL_SPEC} --path ${BROWSER_CACHE_DIR}\`, ` +
        'or pass --browser <path> / set NOEMATA_CHROME to an executable.',
    );
  }

  const consented = await clack.confirm({
    message: `No Chrome found. Download Chrome for Testing to ${BROWSER_CACHE_DIR}? (~150 MB, once)`,
    initialValue: true,
  });
  if (clack.isCancel(consented) || !consented) {
    throw new ChromeNotFoundError(
      'A screenshot needs a browser. Install Chrome, or pass --browser <path> / set NOEMATA_CHROME to an executable.',
    );
  }

  return installChromeForTesting(signal);
}

/**
 * Download Chrome for Testing into our own cache by running the installer with
 * `npx`.
 *
 * Spawned rather than depended on: `@puppeteer/browsers` cannot be bundled (its
 * CLI entry pulls `yargs`, and an optional `proxy-agent` import pulls a 1.8 MB
 * WASM PAC evaluator), so depending on it would put ~2.2 MB of never-executed
 * code in every install of this CLI to serve the rare machine with no browser.
 * `npx` fetches it on demand, only for the user who consented.
 */
async function installChromeForTesting(signal: AbortSignal): Promise<string> {
  const spinner = clack.spinner();
  spinner.start('Downloading Chrome for Testing…');
  try {
    await fsp.mkdir(BROWSER_CACHE_DIR, { recursive: true });
    await execa(
      'npx',
      ['--yes', '@puppeteer/browsers', 'install', CHROME_INSTALL_SPEC, '--path', BROWSER_CACHE_DIR],
      { stdio: 'ignore', signal },
    );
  } catch (error) {
    spinner.stop('Chrome for Testing download failed.');
    throw new ChromeNotFoundError(
      'Could not download Chrome for Testing. Install Chrome yourself, or pass --browser <path>.',
      { cause: error },
    );
  }

  const installed = await findCachedChrome();
  if (installed === null) {
    spinner.stop('Chrome for Testing download failed.');
    throw new ChromeNotFoundError(
      `The installer reported success but left no executable under ${BROWSER_CACHE_DIR}. Pass --browser <path> instead.`,
    );
  }
  spinner.stop('Chrome for Testing installed.');
  return installed;
}

/**
 * A Chrome for Testing this CLI installed previously, newest build first.
 *
 * The installer lays out `<cache>/chrome/<platform>-<buildId>/<archive dir>/…`,
 * with the executable's name and depth varying per platform, so the binary is
 * found by walking the build directory rather than by rebuilding that path.
 */
async function findCachedChrome(): Promise<string | null> {
  const root = path.join(BROWSER_CACHE_DIR, 'chrome');
  const builds = await fsp.readdir(root, { withFileTypes: true }).catch(() => []);
  const directories = builds
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    // Numeric-aware, because build ids are dot-separated numbers: a plain
    // string compare puts `99.0.…` above `131.0.…` on the first character and
    // picks the older browser.
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

  for (const directory of directories) {
    const executable = await findExecutable(path.join(root, directory));
    if (executable !== null) {
      return executable;
    }
  }
  return null;
}

/** The Chrome executable's name on each platform, as the installer unpacks it. */
const EXECUTABLE_NAMES = new Set(['chrome', 'chrome.exe', 'Google Chrome for Testing']);

/**
 * How deep the executable can sit under an unpacked build. The deepest layout
 * is macOS's `<archive>/<name>.app/Contents/MacOS/<name>`; the bound keeps the
 * search out of the framework and locale subtrees beside it, which are far
 * larger than the part worth looking at and hold no executable of ours.
 */
const MAX_EXECUTABLE_DEPTH = 5;

/** Depth-first search for the Chrome executable under an unpacked build. */
async function findExecutable(directory: string, depth = 0): Promise<string | null> {
  const entries = await fsp.readdir(directory, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isFile() && EXECUTABLE_NAMES.has(entry.name)) {
      return full;
    }
    if (entry.isDirectory() && depth < MAX_EXECUTABLE_DEPTH) {
      const found = await findExecutable(full, depth + 1);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}
