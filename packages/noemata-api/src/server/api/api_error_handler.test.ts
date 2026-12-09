import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { SILENT_LOGGER, type Logger } from '@noemata/telemetry/logger';
import { createAPIErrorHandler } from './api_error_handler.ts';

type Context = 'disconnected' | 'connected' | 'unset';

/**
 * A server whose only route fails after setting the request context that
 * `context` names. Returns the levels the handler logged at.
 */
function buildApp(context: Context) {
  const logged: string[] = [];
  const logger: Logger = {
    ...SILENT_LOGGER,
    debug: () => logged.push('debug'),
    error: () => logged.push('error'),
  };
  const app = Fastify();
  app.setErrorHandler(createAPIErrorHandler(logger));
  app.get('/fails', async (request) => {
    if (context !== 'unset') {
      const client = new AbortController();
      if (context === 'disconnected') {
        client.abort();
      }
      // A bare instance has no request-context plugin to set `context`.
      (request as { context: unknown }).context = { signal: client.signal };
    }
    throw new Error('The work failed');
  });
  return { app, logged };
}

describe('createAPIErrorHandler', () => {
  it.each<[Context, { status: number; body: string; logged: string[] }]>([
    ['disconnected', { status: 499, body: '', logged: ['debug'] }],
    ['connected', { status: 500, body: 'The work failed', logged: ['error'] }],
    ['unset', { status: 500, body: 'The work failed', logged: ['error'] }],
  ])('answers an error with a %s client', async (context, expected) => {
    const { app, logged } = buildApp(context);

    const response = await app.inject({ method: 'GET', url: '/fails' });

    expect({
      status: response.statusCode,
      body: response.body === '' ? '' : response.json().message,
      logged,
    }).toEqual(expected);
  });
});
