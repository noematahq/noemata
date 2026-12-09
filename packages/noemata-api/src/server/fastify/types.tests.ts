import Fastify from 'fastify';
import type { ToNumber } from '@noemata/std-types/casts.ts';
import type { Assert, IsAny, Equal } from '@noemata/std-types/assertions.ts';
import { ts } from '@noemata/tinyschema';
import type { ExtractRequestBody, ClientResponseOf } from '@noemata/tinyschema/oats';
import { oats } from '@noemata/tinyschema/oats';
import { LoginSpec } from '@noemata/specs/api/api.ts';
import { createAPIFromSchema } from './create_api_from_schema.ts';

const _api = oats.object({
  info: oats.info({
    title: 'test',
    version: '0.0.0',
  }),
  paths: oats.paths({
    '/login': LoginSpec,
    '/optional-query': oats.path({
      get: oats.operation({
        parameters: [oats.parameter({ name: 'filter', in: 'query', required: false })],
      }),
    }),
  }),
});

type TestSpec = typeof _api;

const api = createAPIFromSchema<TestSpec>()(Fastify());

api.post('/login', { spec: LoginSpec.post }, (_request, response) => {
  type Body = typeof _request.params.body;
  type Params = typeof _request.params.path;
  type Query = typeof _request.params.query;

  type ExpectedBody = ExtractRequestBody<typeof LoginSpec.post>;
  type ExpectedResponse = ClientResponseOf<typeof LoginSpec.post, false>;
  type ExpectedStatuses = ToNumber<keyof NonNullable<typeof LoginSpec.post.responses>>;

  type _bodyNotAny = Assert<IsAny<Body> extends false ? true : false>;
  type _paramsNotAny = Assert<IsAny<Params> extends false ? true : false>;
  type _queryNotAny = Assert<IsAny<Query> extends false ? true : false>;

  type _bodyMatches = Assert<Equal<Body, ExpectedBody>>;

  // All status codes in the spec must be represented in the response union.
  type _statusMatchesSpec = Assert<Equal<ExpectedResponse['status'], ExpectedStatuses>>;
  // Ensure the 200 variant exists and data isn't `undefined`.
  type _dataFor200NotUndefined = Assert<
    Equal<
      Extract<ExpectedResponse, { status: 200 }>['data'] extends undefined ? true : false,
      false
    >
  >;
  // @ts-expect-error Argument of type '201' is not assignable to parameter of type '200 | 400'
  response.response(201).json({ acknowledged: true });

  const res = response.reply(200).json({ acknowledged: true });

  return res;
});

api.get('/optional-query', { spec: _api.paths['/optional-query'].get }, (_request) => {
  type _optionalQueryMatches = Assert<Equal<typeof _request.params.query, { filter?: string }>>;
  return Promise.reject(new Error('type-only route'));
});

// The handler receives the union of types declared for the request's media types.
const _multiContentType = oats.path({
  post: oats.operation({
    requestBody: oats.requestBody({
      content: {
        ...oats.json({ schema: ts.robject({ foo: ts.string() }) }),
        ...oats.protobuf(),
      },
    }),
  }),
});

const _anyContentType = oats.path({
  post: oats.operation({
    requestBody: oats.requestBody({ content: { ...oats.any() } }),
  }),
});

const _noRequestBody = oats.path({ post: oats.operation({}) });

/** True only for `unknown` (and `any`, which the sibling assertions rule out). */
type IsUnknown<T> = unknown extends T ? true : false;

// `protobuf` and `*/*` declare no decoded type. The request body type is `unknown`.
type _multiContentTypeBody = Assert<IsUnknown<ExtractRequestBody<typeof _multiContentType.post>>>;
type _anyContentTypeBody = Assert<IsUnknown<ExtractRequestBody<typeof _anyContentType.post>>>;

// A single media type with a declared schema retains its type.
type _singleContentTypeBody = Assert<
  Equal<IsUnknown<ExtractRequestBody<typeof LoginSpec.post>>, false>
>;

// An operation without a request body has no body type.
type _noBody = Assert<Equal<ExtractRequestBody<typeof _noRequestBody.post>, never>>;

// Additional multi-status coverage test
const multi = oats.path({
  post: oats.operation({
    responses: oats.responses({
      '200': oats.response({
        description: 'ok',
        content: oats.json({
          schema: ts.robject({
            foo: ts.string(),
          }),
        }),
      }),
      '401': oats.response({
        description: 'unauthorized',
      }),
    }),
  }),
});

const _api2 = oats.object({
  info: oats.info({ title: 'test2', version: '0.0.0' }),
  paths: oats.paths({
    '/multi': multi,
  }),
});

type TestSpec2 = typeof _api2;

const api2 = createAPIFromSchema<TestSpec2>()(Fastify());

api2.post('/multi', { spec: multi.post }, (_req, res) => {
  type ExpectedMultiResponse = ClientResponseOf<typeof multi.post, false>;
  type ExpectedMultiStatuses = ToNumber<keyof NonNullable<typeof multi.post.responses>>;
  type _multiStatusMatchesSpec = Assert<
    Equal<ExpectedMultiResponse['status'], ExpectedMultiStatuses>
  >;

  // Negative test: if a status code present in the spec is missing from the inferred union,
  // we should get a type error.
  type BrokenMissing401 = Exclude<ExpectedMultiResponse, { status: 401 }>;
  // @ts-expect-error Removing declared status 401 makes the response union incomplete.
  type _missing401ShouldError = Assert<Equal<BrokenMissing401['status'], ExpectedMultiStatuses>>;

  // @ts-expect-error 500 not defined
  res.reply(500).send();

  // @ts-expect-error Property 'send' does not exist on type
  res.reply(200).send();

  // @ts-expect-error Argument of type '{}' is not assignable to parameter of type 'AugmentedRequired<{ foo?: string | undefined; }, "foo">'.
  res.reply(200).json({});

  // Both statuses defined in the spec must be accepted
  void res.reply(200).json({ foo: 'bar' });
  return res.reply(401).send();
});
