import fsp from 'node:fs/promises';

/** Managed headless Chrome on an ephemeral debugging port. */
export interface LaunchedChrome {
  pid: number;
  port: number;
  /** Transfer lifetime from this invocation to the persisted browser state. */
  release: () => void;
  kill: () => Promise<void>;
}

/**
 * Launch a headless Chrome for screenshot captures.
 *
 * `--ignore-certificate-errors` because a local Noemata serves TLS from an
 * mkcert or self-signed certificate that this machine's Chrome has no reason to
 * trust. The flag is scoped to the project-specific headless browser that this
 * command manages and points at a URL the CLI resolved itself.
 */
export async function launchChrome({
  chromePath,
  userDataDir,
  signal,
}: {
  chromePath: string;
  userDataDir: string;
  signal: AbortSignal;
}): Promise<LaunchedChrome> {
  const { launch } = await import('chrome-launcher');
  await fsp.mkdir(userDataDir, { recursive: true });
  const chrome = await launch({
    chromePath,
    userDataDir,
    handleSIGINT: false,
    chromeFlags: [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--ignore-certificate-errors',
      // Nothing here is a real browsing session, and both of these make a
      // container or CI run behave like a developer's machine.
      '--no-first-run',
      '--no-default-browser-check',
    ],
  });

  // The browser is a detached process and may outlive this CLI invocation when
  // requested. The explicit kill function remains usable after `unref()`.
  chrome.process.unref();
  let killed = false;
  const kill = async (): Promise<void> => {
    if (killed) {
      return;
    }
    killed = true;
    signal.removeEventListener('abort', onAbort);
    await chrome.kill();
  };
  // An abort between launch and capture would otherwise leave the browser
  // running with nothing left to stop it.
  const onAbort = (): void => {
    void kill();
  };
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) {
    await kill();
    signal.throwIfAborted();
  }

  return {
    pid: chrome.pid,
    port: chrome.port,
    release: () => signal.removeEventListener('abort', onAbort),
    kill,
  };
}
