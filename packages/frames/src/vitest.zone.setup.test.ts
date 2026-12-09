import { MessageChannel } from 'node:worker_threads';
import { expect, test } from 'vitest';
import { initBrowserTelemetry } from '@noemata/telemetry/browser';

test('browser telemetry preserves Node-style MessagePort messages', async () => {
  initBrowserTelemetry({ enabled: true }, { runId: null, untracedURLs: [] });
  const { port1, port2 } = new MessageChannel();
  try {
    const received = new Promise((resolve) => port1.once('message', resolve));
    port2.postMessage({ type: 'upAndRunning' });
    expect(await received).toEqual({ type: 'upAndRunning' });
  } finally {
    port1.close();
  }
});
