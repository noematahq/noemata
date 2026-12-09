import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SCREENSHOT_BANNER } from '@noemata/noemata-app/shared/render/screenshot_banner.ts';
import { withAbort } from '@noemata/std/abort.ts';
import { capturePage } from './capture_page.ts';
import { CDPError, RenderTimeoutError } from './screenshot_errors.ts';

const mocks = vi.hoisted(() => ({ connect: vi.fn() }));

vi.mock('./cdp_session.ts', () => ({ CDPSession: { connect: mocks.connect } }));

const baseOptions = {
  port: 9222,
  url: 'https://localhost/render/@frames/demo',
  encodedPage: 'encoded-block',
  captureContext: 'dev',
  runId: 'run-1',
  authentication: { none: {} },
  viewport: { width: 1600, height: 1000, deviceScaleFactor: 2 },
  timeoutMs: 1_000,
  signal: new AbortController().signal,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('capturePage', () => {
  it('injects a large block before navigation without putting it in the URL', async () => {
    const encodedPage = 'x'.repeat(128 * 1024);
    let evaluations = 0;
    const send = vi.fn(
      async (method: string, _params: Record<string, unknown>): Promise<unknown> => {
        if (method === 'Runtime.evaluate') {
          evaluations += 1;
          return evaluations === 1
            ? { result: { value: false } }
            : { result: { value: { state: 'stable', pathname: '/render/@frames/demo' } } };
        }
        if (method === 'Page.addScriptToEvaluateOnNewDocument') {
          return { identifier: 'script-1' };
        }
        if (method === 'Page.captureScreenshot') {
          return { data: Buffer.from('png').toString('base64') };
        }
        return {};
      },
    );
    mocks.connect.mockResolvedValue({ send, close: vi.fn() });

    await expect(capturePage({ ...baseOptions, encodedPage })).resolves.toEqual({
      image: Buffer.from('png'),
      reusedDocument: false,
    });

    expect(send).toHaveBeenCalledWith(
      'Page.navigate',
      { url: baseOptions.url },
      expect.any(AbortSignal),
    );
    const scriptCall = send.mock.calls.find(
      ([method]) => method === 'Page.addScriptToEvaluateOnNewDocument',
    );
    expect(scriptCall?.[1]).toEqual({ source: expect.stringContaining(encodedPage) });
    expect(baseOptions.url).not.toContain(encodedPage);
  });

  it('replaces the block in an existing matching document without navigating', async () => {
    let evaluations = 0;
    const send = vi.fn(async (method: string): Promise<unknown> => {
      if (method === 'Runtime.evaluate') {
        evaluations += 1;
        return evaluations === 1
          ? { result: { value: true } }
          : { result: { value: { state: 'stable', pathname: '/render/@frames/demo' } } };
      }
      if (method === 'Page.captureScreenshot') {
        return { data: Buffer.from('live').toString('base64') };
      }
      return {};
    });
    mocks.connect.mockResolvedValue({ send, close: vi.fn() });

    await expect(capturePage(baseOptions)).resolves.toEqual({
      image: Buffer.from('live'),
      reusedDocument: true,
    });

    expect(send).not.toHaveBeenCalledWith('Page.navigate', expect.anything(), expect.anything());
  });

  it('keeps the override on documents loaded during the capture', async () => {
    let evaluations = 0;
    const send = vi.fn(async (method: string): Promise<unknown> => {
      if (method === 'Runtime.evaluate') {
        evaluations += 1;
        return evaluations === 1
          ? { result: { value: true } }
          : { result: { value: { state: 'stable', pathname: '/render/@frames/demo' } } };
      }
      if (method === 'Page.addScriptToEvaluateOnNewDocument') {
        return { identifier: 'script-1' };
      }
      if (method === 'Page.captureScreenshot') {
        return { data: Buffer.from('live').toString('base64') };
      }
      return {};
    });
    mocks.connect.mockResolvedValue({ send, close: vi.fn() });

    await capturePage(baseOptions);

    const order = send.mock.calls
      .map(([method]) => method)
      .filter((method) => method.startsWith('Page.') || method === 'Runtime.evaluate');
    expect(order).toEqual([
      'Page.enable',
      'Page.addScriptToEvaluateOnNewDocument',
      // Checks for a live replacement and the render state.
      'Runtime.evaluate',
      'Runtime.evaluate',
      'Page.captureScreenshot',
      // Flushes telemetry.
      'Runtime.evaluate',
      'Page.removeScriptToEvaluateOnNewDocument',
      'Page.disable',
    ]);
  });

  it('flushes the page telemetry after the capture, and keeps the image when the flush fails', async () => {
    const calls: string[] = [];
    let evaluations = 0;
    const send = vi.fn(
      async (method: string, params: Record<string, unknown>): Promise<unknown> => {
        if (method === 'Runtime.evaluate' && params.awaitPromise === true) {
          calls.push('flush');
          throw new CDPError('Runtime.evaluate', 'Execution context was destroyed.');
        }
        if (method === 'Runtime.evaluate') {
          evaluations += 1;
          return evaluations === 1
            ? { result: { value: true } }
            : { result: { value: { state: 'stable', pathname: '/render/@frames/demo' } } };
        }
        if (method === 'Page.captureScreenshot') {
          calls.push('capture');
          return { data: Buffer.from('png').toString('base64') };
        }
        return {};
      },
    );
    mocks.connect.mockResolvedValue({ send, close: vi.fn() });

    await expect(capturePage(baseOptions)).resolves.toEqual({
      image: Buffer.from('png'),
      reusedDocument: true,
    });
    expect(calls).toEqual(['capture', 'flush']);
  });

  it('applies the render timeout while Page.navigate is still pending', async () => {
    const send = vi.fn(
      async (
        method: string,
        _params: Record<string, unknown>,
        signal: AbortSignal,
      ): Promise<unknown> => {
        if (method === 'Runtime.evaluate') {
          return { result: { value: false } };
        }
        if (method === 'Page.addScriptToEvaluateOnNewDocument') {
          return { identifier: 'script-1' };
        }
        if (method === 'Page.navigate') {
          return withAbort(new Promise<never>(() => {}), signal);
        }
        return {};
      },
    );
    mocks.connect.mockResolvedValue({ send, close: vi.fn() });

    const capture = capturePage({ ...baseOptions, timeoutMs: 20 });

    await expect(capture).rejects.toSatisfy(RenderTimeoutError.is);
    expect(send).toHaveBeenCalledWith('Page.disable', {}, expect.any(AbortSignal));
  });

  it('emulates a viewport that is taller than the frame by the banner', async () => {
    let evaluations = 0;
    const send = vi.fn(async (method: string): Promise<unknown> => {
      if (method === 'Runtime.evaluate') {
        evaluations += 1;
        return evaluations === 1
          ? { result: { value: true } }
          : { result: { value: { state: 'stable', pathname: '/render/@frames/demo' } } };
      }
      if (method === 'Page.captureScreenshot') {
        return { data: Buffer.from('png').toString('base64') };
      }
      return {};
    });
    mocks.connect.mockResolvedValue({ send, close: vi.fn() });

    await capturePage(baseOptions);

    expect(send).toHaveBeenCalledWith(
      'Emulation.setDeviceMetricsOverride',
      {
        width: 1600,
        height: 1000 + SCREENSHOT_BANNER.height,
        deviceScaleFactor: 2,
        mobile: false,
      },
      expect.any(AbortSignal),
    );
  });
});
