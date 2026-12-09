import { setTimeout as delay } from 'node:timers/promises';
import {
  RENDER_FLUSH_TELEMETRY_PROPERTY,
  RENDER_STATE_ATTRIBUTE,
  type RenderState,
} from '@noemata/noemata-app/shared/render/render_state.ts';
import { SCREENSHOT_BANNER } from '@noemata/noemata-app/shared/render/screenshot_banner.ts';
import { CDPSession } from './cdp_session.ts';
import {
  buildInitialPageOverrideScript,
  buildLivePageOverrideExpression,
} from './page_override_injection.ts';
import { CDPError, RenderFailedError, RenderTimeoutError } from './screenshot_errors.ts';
import { authorizeRequests } from './authorize_requests.ts';
import type { BrowserAuthentication } from './browser_authentication.ts';

/** How often the page is asked whether it has finished rendering. */
const POLL_INTERVAL_MS = 100;

/** Wall-clock budget for the page to export its telemetry after the capture. */
const FLUSH_TIMEOUT_MS = 5_000;

export interface CapturePageOptions {
  /** The debugging port `chrome-launcher` bound. */
  port: number;
  /** Fully-qualified `/render/@frames/…` URL to shoot. */
  url: string;
  /** The base64url-encoded file that holds the `--page` override, when one was given. */
  encodedPage: string | undefined;
  /** Distinguishes documents loaded from development and production servers. */
  captureContext: string;
  /** Stamped on every span and log record the page emits during this capture. */
  runId: string;
  /** What gives the page an authenticated API (see `resolveBrowserAuthentication`). */
  authentication: BrowserAuthentication;
  /**
   * The viewport the *frame* lays out against. The Noemata banner sits below
   * it, so the emulated viewport is {@link SCREENSHOT_BANNER.height} taller and
   * `--height` keeps meaning the height the frame gets.
   */
  viewport: { width: number; height: number; deviceScaleFactor: number };
  /** Wall-clock budget for the page to reach a final DOM. */
  timeoutMs: number;
  signal: AbortSignal;
}

export interface CapturePageResult {
  image: Buffer;
  /** True when the override changed without navigating to a new document. */
  reusedDocument: boolean;
}

/**
 * Renders one page to a stable DOM and returns its PNG and document-reuse status.
 *
 * The wait is on the surface's own published state rather than a network-idle
 * or a fixed sleep: a frame's queries resolve in waves, and the engine keeps
 * committing renders after the last response lands, so only the page can say
 * when its DOM has stopped moving.
 */
export async function capturePage(options: CapturePageOptions): Promise<CapturePageResult> {
  const {
    port,
    url,
    encodedPage,
    captureContext,
    runId,
    authentication,
    viewport,
    timeoutMs,
    signal,
  } = options;
  const session = await CDPSession.connect(port, signal);
  try {
    // This session subscribes to no network events. It does not need
    // `Network.enable`.

    // Set up before navigating: the app's very first request is an authed API
    // call, so arriving without credentials bounces the render route to /login.
    if ('cookies' in authentication) {
      await Promise.all(
        authentication.cookies.map((cookie) =>
          session.send(
            'Network.setCookie',
            { name: cookie.name, value: cookie.value, url, path: '/', httpOnly: true },
            signal,
          ),
        ),
      );
    }
    if ('basic' in authentication) {
      await authorizeRequests(session, { url, auth: authentication.basic, signal });
    }

    await session.send(
      'Emulation.setDeviceMetricsOverride',
      {
        width: viewport.width,
        height: viewport.height + SCREENSHOT_BANNER.height,
        deviceScaleFactor: viewport.deviceScaleFactor,
        mobile: false,
      },
      signal,
    );

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const renderSignal = AbortSignal.any([signal, timeoutSignal]);
    const progress: RenderProgress = { lastState: null };
    let reusedDocument = false;
    // Apply the override to every document loaded during this capture. A kept
    // browser reloads after a development server restart; without this script,
    // the reloaded route would not have the override.
    let seed: NewDocumentSeed | null = null;
    try {
      try {
        seed = await seedNewDocuments({
          session,
          encodedPage,
          captureContext,
          runId,
          signal: renderSignal,
        });
        const replaced = await tryReplaceLivePage({
          session,
          url,
          encodedPage,
          captureContext,
          runId,
          signal: renderSignal,
        });
        reusedDocument = replaced;
        if (!replaced) {
          await navigate({ session, url, signal: renderSignal });
        }
        await waitForRenderState({ session, timeoutMs, progress, signal: renderSignal });
      } catch (error) {
        if (timeoutSignal.aborted && !signal.aborted && !RenderTimeoutError.is(error)) {
          throw new RenderTimeoutError(timeoutMs, progress.lastState);
        }
        throw error;
      }

      const { data } = await session.send<{ data: string }>(
        'Page.captureScreenshot',
        { format: 'png', captureBeyondViewport: false },
        signal,
      );
      await flushPageTelemetry(session, signal);
      return { image: Buffer.from(data, 'base64'), reusedDocument };
    } finally {
      // Remove the script before reusing a kept browser. A separate timeout
      // bounds cleanup when the render timeout ended the capture.
      const cleanupSignal = AbortSignal.any([signal, AbortSignal.timeout(POLL_INTERVAL_MS * 10)]);
      if (seed !== null) {
        await session
          .send(
            'Page.removeScriptToEvaluateOnNewDocument',
            { identifier: seed.identifier },
            cleanupSignal,
          )
          .catch(() => undefined);
      }
      await session.send('Page.disable', {}, cleanupSignal).catch(() => undefined);
    }
  } finally {
    session.close();
  }
}

interface RenderProgress {
  lastState: RenderState | null;
}

/** Replaces the override in a loaded render page when its capture context matches. */
async function tryReplaceLivePage({
  session,
  url,
  encodedPage,
  captureContext,
  runId,
  signal,
}: {
  session: CDPSession;
  url: string;
  encodedPage: string | undefined;
  captureContext: string;
  runId: string;
  signal: AbortSignal;
}): Promise<boolean> {
  try {
    const evaluated = await session.send<{
      result: { value?: boolean };
      exceptionDetails?: unknown;
    }>(
      'Runtime.evaluate',
      {
        expression: buildLivePageOverrideExpression({ url, encodedPage, captureContext, runId }),
        returnByValue: true,
      },
      signal,
    );
    return evaluated.exceptionDetails === undefined && evaluated.result.value === true;
  } catch (error) {
    // A new browser starts on `about:blank`, and a previous document may have
    // lost its execution context. Navigation is the recovery for either CDP
    // state, while cancellation still belongs to the caller.
    if (CDPError.is(error)) {
      return false;
    }
    throw error;
  }
}

/** The script registered by {@link seedNewDocuments}. */
interface NewDocumentSeed {
  identifier: string;
}

/** Registers the script that sets the override before app code runs in each new document. */
async function seedNewDocuments({
  session,
  encodedPage,
  captureContext,
  runId,
  signal,
}: {
  session: CDPSession;
  encodedPage: string | undefined;
  captureContext: string;
  runId: string;
  signal: AbortSignal;
}): Promise<NewDocumentSeed> {
  // Chrome requires the Page domain for new-document scripts.
  await session.send('Page.enable', {}, signal);
  return session.send<{ identifier: string }>(
    'Page.addScriptToEvaluateOnNewDocument',
    { source: buildInitialPageOverrideScript({ encodedPage, captureContext, runId }) },
    signal,
  );
}

/** Navigates to the render route. */
async function navigate({
  session,
  url,
  signal,
}: {
  session: CDPSession;
  url: string;
  signal: AbortSignal;
}): Promise<void> {
  const navigation = await session.send<{ errorText?: string }>('Page.navigate', { url }, signal);
  if (navigation.errorText) {
    throw new RenderFailedError(
      `Chrome could not navigate to the render route: ${navigation.errorText}`,
    );
  }
}

/**
 * Poll until the surface reports a final DOM, it reports a failure, or the
 * budget runs out.
 *
 * Polling rather than a CDP event subscription because the condition is the
 * app's, not the browser's — there is no lifecycle event that means "the engine
 * stopped re-rendering", and a `Runtime.evaluate` every 100ms costs nothing
 * against a page that is busy doing real work.
 */
async function waitForRenderState({
  session,
  timeoutMs,
  progress,
  signal,
}: {
  session: CDPSession;
  timeoutMs: number;
  progress: RenderProgress;
  signal: AbortSignal;
}): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    const { state, pathname } = await readPageProgress(session, signal);
    if (state !== null) {
      progress.lastState = state;
    }
    if (state === 'stable') {
      return;
    }
    if (state === 'error') {
      throw new RenderFailedError(
        (await readRenderError(session, signal)) ??
          'The frame reported that it could not be rendered.',
      );
    }
    // The render route redirects here when the session is not authenticated.
    // Caught explicitly because the surface never mounts on `/login`, so its
    // state attribute stays absent and the wait would otherwise burn the whole
    // budget before reporting a problem that is immediately actionable.
    if (pathname.startsWith('/login')) {
      throw new RenderFailedError(
        'The server rejected the session and redirected to /login. This deployment needs credentials — ' +
          'set NOEMATA_USERNAME / NOEMATA_PASSWORD in the project `.env`.',
      );
    }
    if (Date.now() >= deadline) {
      throw new RenderTimeoutError(timeoutMs, progress.lastState);
    }
    await delay(POLL_INTERVAL_MS, undefined, { signal });
  }
}

/**
 * Export the telemetry the page buffered during the capture, before the caller
 * closes the browser. Best-effort: a page without the flush function, or one
 * whose export fails or outlasts the budget, still yields its screenshot.
 */
async function flushPageTelemetry(session: CDPSession, signal: AbortSignal): Promise<void> {
  const flushSignal = AbortSignal.any([signal, AbortSignal.timeout(FLUSH_TIMEOUT_MS)]);
  try {
    await session.send(
      'Runtime.evaluate',
      {
        expression: `globalThis[${JSON.stringify(RENDER_FLUSH_TELEMETRY_PROPERTY)}]?.()`,
        awaitPromise: true,
      },
      flushSignal,
    );
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
  }
}

/** The surface's published state and where the page ended up, read together. */
async function readPageProgress(
  session: CDPSession,
  signal: AbortSignal,
): Promise<{ state: RenderState | null; pathname: string }> {
  let evaluated;
  try {
    evaluated = await session.send<{
      result: { value?: { state: RenderState | null; pathname: string } };
    }>(
      'Runtime.evaluate',
      {
        expression: `({
        state: document.documentElement.getAttribute(${JSON.stringify(RENDER_STATE_ATTRIBUTE)}),
        pathname: location.pathname,
      })`,
        returnByValue: true,
      },
      signal,
    );
  } catch (error) {
    // `Page.navigate` resolves when the navigation commits, not when the new
    // execution context exists, so a poll landing in that window is answered
    // with "Cannot find context with specified id". That is the page not being
    // ready yet, not a failure — report it as such and poll again. A dead
    // session keeps failing and the caller's deadline ends the wait.
    if (CDPError.is(error)) {
      return { state: null, pathname: '' };
    }
    throw error;
  }
  return evaluated.result.value ?? { state: null, pathname: '' };
}

/** The message the surface rendered, so a failure names the cause. */
async function readRenderError(session: CDPSession, signal: AbortSignal): Promise<string | null> {
  const { result } = await session.send<{ result: { value?: string } }>(
    'Runtime.evaluate',
    { expression: 'document.body.innerText.trim()', returnByValue: true },
    signal,
  );
  const text = result.value?.trim();
  return text ? text : null;
}
