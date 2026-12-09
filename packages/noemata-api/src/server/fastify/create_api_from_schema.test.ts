import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import { createAPIFromSchema } from './create_api_from_schema.ts';

const OK = oats.responses({
  '200': oats.response({ content: oats.json({ schema: ts.robject({}) }) }),
});

const ResolveSpec = oats.path({
  post: oats.operation({
    requestBody: oats.requestBody({
      content: oats.json({
        schema: ts.robject({
          take: ts.string({ enum: ts.enum('ours', 'theirs') }),
          expected: ts.oneOf([ts.string(), ts.null()]),
        }),
      }),
    }),
    responses: OK,
  }),
});

const ForwardSpec = oats.path({
  post: oats.operation({
    requestBody: oats.requestBody({ content: oats.any() }),
    responses: OK,
  }),
});

const _api = oats.object({
  info: oats.info({ title: 'test', version: '0.0.0' }),
  paths: oats.paths({ '/resolve': ResolveSpec, '/forward': ForwardSpec }),
});

/**
 * Build JSON-validation and raw-body routes, and record the bodies each handler receives.
 */
function buildApp() {
  const resolved: unknown[] = [];
  const forwarded: unknown[] = [];
  const app = Fastify();

  createAPIFromSchema<typeof _api>()(app).post(
    '/resolve',
    { spec: ResolveSpec.post },
    (request, response) => {
      resolved.push(request.params.body);
      return response.reply(200).json({});
    },
  );

  app.register((scope, _opts, done) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, next) => {
      next(null, body);
    });
    createAPIFromSchema<typeof _api>()(scope).post(
      '/forward',
      { spec: ForwardSpec.post },
      (request, response) => {
        forwarded.push(request.params.body);
        return response.reply(200).json({});
      },
    );
    done();
  });

  return { app, resolved, forwarded };
}

describe('createAPIFromSchema request body validation', () => {
  it('passes a body that matches the schema to the handler', async () => {
    const { app, resolved } = buildApp();

    const response = await app.inject({
      method: 'POST',
      url: '/resolve',
      payload: { take: 'ours', expected: null },
    });

    expect(response.statusCode).toBe(200);
    expect(resolved).toEqual([{ take: 'ours', expected: null }]);
  });

  it.each([
    [
      'a value outside an enum',
      { take: 'mine', expected: null },
      'body/take Instance does not match any of ["ours","theirs"].',
    ],
    [
      'a missing required field',
      { take: 'ours' },
      'body Instance does not have required property "expected".',
    ],
    ['no body', undefined, 'body Instance type "null" is invalid. Expected "object".'],
  ])('answers 400 for %s', async (_case, payload, message) => {
    const { app, resolved } = buildApp();

    const response = await app.inject({ method: 'POST', url: '/resolve', payload });

    expect({ statusCode: response.statusCode, message: response.json().message }).toEqual({
      statusCode: 400,
      message,
    });
    expect(resolved).toEqual([]);
  });

  it('validates a body sent as another content type against the JSON schema', async () => {
    // The JSON schema applies to this body even though its content type is text/plain.
    const { app, resolved } = buildApp();

    const response = await app.inject({
      method: 'POST',
      url: '/resolve',
      headers: { 'content-type': 'text/plain' },
      payload: '{"take":"ours","expected":null}',
    });

    expect(response.statusCode).toBe(400);
    expect(resolved).toEqual([]);
  });

  it.each([
    ['application/json', 'SELECT 1'],
    ['text/plain', 'SELECT 1'],
    ['application/octet-stream', 'ÿþ'],
  ])('passes a %s body through a route that accepts any media type', async (type, payload) => {
    const { app, forwarded } = buildApp();

    const response = await app.inject({
      method: 'POST',
      url: '/forward',
      headers: { 'content-type': type },
      payload: Buffer.from(payload, 'latin1'),
    });

    expect(response.statusCode).toBe(200);
    expect(forwarded).toEqual([Buffer.from(payload, 'latin1')]);
  });
});
