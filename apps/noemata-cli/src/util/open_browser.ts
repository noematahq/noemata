import { execFile } from 'node:child_process';

/**
 * The platform command that opens {@link url} in the user's default browser.
 * Split out (and pure) so it can be unit-tested without spawning anything.
 *
 * - macOS: `open <url>`
 * - Windows: `cmd /c start "" <url>` (the empty `""` is `start`'s window-title
 *   argument, so a URL with `&` isn't mistaken for it)
 * - Linux/other: `xdg-open <url>`
 */
export function browserOpenCommand(
  platform: NodeJS.Platform,
  url: string,
): { command: string; args: string[] } {
  if (platform === 'darwin') {
    return { command: 'open', args: [url] };
  }
  if (platform === 'win32') {
    return { command: 'cmd', args: ['/c', 'start', '', url] };
  }
  return { command: 'xdg-open', args: [url] };
}

/**
 * Open {@link url} in the default browser, best-effort: failures (no opener on
 * the PATH, headless host) are swallowed, and the child is detached/unref'd so
 * it never keeps an attached `up` alive. Never throws.
 */
export function openBrowser(url: string): void {
  const { command, args } = browserOpenCommand(process.platform, url);
  try {
    const child = execFile(command, args, () => {});
    child.on('error', () => {});
    child.unref();
  } catch {
    // Opening the browser is a convenience; never let it break `up`.
  }
}
