import { createRequire } from 'node:module';
import { once } from 'node:events';
import type { IncomingMessage, createServer, request } from 'node:http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { expect, it } from 'vitest';
import {
  isSuppressedOutgoingRequest,
  suppressOutgoingRequestSpans,
} from '../../shared/tracing/suppressed_origins.ts';

it('suppresses IPv6 URL credentials with real HTTP instrumentation and restores tracing afterward', async () => {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  const instrumentation = new HttpInstrumentation({
    enabled: false,
    ignoreOutgoingRequestHook: isSuppressedOutgoingRequest,
    ignoreIncomingRequestHook: () => true,
  });
  instrumentation.setTracerProvider(provider);
  instrumentation.enable();
  // Load the native module through the instrumentation's require hook.
  const http: { createServer: typeof createServer; request: typeof request } = createRequire(
    import.meta.url,
  )('node:http');
  const server = http.createServer((_request, response) => response.end('ok'));
  const lifetime = new AbortController();
  try {
    server.listen(0, '::1');
    await once(server, 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Expected TCP server address');
    }
    const origin = `http://[::1]:${address.port}`;
    const send = async (path: string, suppress: boolean) => {
      const response = new Promise<IncomingMessage>((resolve, reject) => {
        const release = suppress ? suppressOutgoingRequestSpans(origin) : () => {};
        try {
          const request = http.request(
            new URL(path, origin),
            { signal: lifetime.signal, agent: false },
            resolve,
          );
          request.on('error', reject);
          request.end();
        } finally {
          release();
        }
      });
      const incoming = await response;
      incoming.resume();
      await once(incoming, 'end');
    };
    await send('/webhook/fake-secret?token=fake-secret', true);
    await provider.forceFlush();
    expect(exporter.getFinishedSpans()).toHaveLength(0);
    await send('/control', false);
    await provider.forceFlush();
    expect(exporter.getFinishedSpans()).toHaveLength(1);
    expect(JSON.stringify(exporter.getFinishedSpans()[0].attributes)).not.toContain('fake-secret');
  } finally {
    lifetime.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    instrumentation.disable();
    await provider.shutdown();
  }
});
