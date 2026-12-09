import { expectTypeOf, test } from 'vitest';
import { ts } from '@noemata/tinyschema';
import { oats } from './oats.ts';

// ============================================================================
// oats.content() tests - infers _T from Schema
// ============================================================================

const contentWithString = oats.content({ schema: ts.string() });
const contentWithObject = oats.content({
  schema: ts.robject({ name: ts.string(), age: ts.number() }),
});
test('oats.content infers _T', () => {
  type ContentString = typeof contentWithString._T;
  type ContentObject = typeof contentWithObject._T;

  expectTypeOf<ContentString>().toEqualTypeOf<string>();
  expectTypeOf<ContentObject>().toMatchObjectType<{
    name: string;
    age: number;
  }>();
});

// ============================================================================
// oats.json() tests - wraps content in application/json
// ============================================================================

const jsonString = oats.json({ schema: ts.string() });
const jsonObject = oats.json({
  schema: ts.robject({ id: ts.string() }),
});
test('oats.json wraps schema and preserves _T', () => {
  type JsonString = (typeof jsonString)['application/json']['_T'];
  type JsonObject = (typeof jsonObject)['application/json']['_T'];

  expectTypeOf<JsonString>().toEqualTypeOf<string>();
  expectTypeOf<JsonObject>().toMatchObjectType<{ id: string }>();
});

// ============================================================================
// oats.requestBody() tests
// ============================================================================

const requestBody = oats.requestBody({
  description: 'User data',
  content: oats.json({ schema: ts.robject({ email: ts.string() }) }),
  required: true,
});
test('oats.requestBody preserves _T', () => {
  type RequestBody = (typeof requestBody.content)['application/json']['_T'];
  expectTypeOf<RequestBody>().toMatchObjectType<{ email: string }>();
});

// ============================================================================
// oats.responses() tests
// ============================================================================

const responses = oats.responses({
  200: {
    description: 'Success',
    content: oats.json({ schema: ts.robject({ id: ts.string() }) }),
  },
  404: {
    description: 'Not found',
  },
});
test('oats.responses preserves _T by status', () => {
  type Response200 = (typeof responses)['200']['content']['application/json']['_T'];
  expectTypeOf<Response200>().toMatchObjectType<{ id: string }>();
});

// ============================================================================
// oats.path() tests - combines operations with responses
// ============================================================================

const pathItem = oats.path({
  get: oats.operation({
    responses: oats.responses({
      200: {
        description: 'User found',
        content: oats.json({ schema: ts.robject({ name: ts.string() }) }),
      },
    }),
  }),
  post: oats.operation({
    requestBody: oats.requestBody({
      content: oats.json({ schema: ts.robject({ email: ts.string() }) }),
    }),
    responses: oats.responses({
      201: {
        description: 'User created',
        content: oats.json({ schema: ts.robject({ id: ts.string() }) }),
      },
    }),
  }),
});

test('oats.path composes operations with _T', () => {
  type GetResponse = (typeof pathItem.get.responses)['200']['content']['application/json']['_T'];
  type PostBody = (typeof pathItem.post.requestBody.content)['application/json']['_T'];
  type PostResponse = (typeof pathItem.post.responses)['201']['content']['application/json']['_T'];

  expectTypeOf<GetResponse>().toMatchObjectType<{ name: string }>();
  expectTypeOf<PostBody>().toMatchObjectType<{ email: string }>();
  expectTypeOf<PostResponse>().toMatchObjectType<{ id: string }>();
});

// ============================================================================
// oats.object() tests - full OpenAPI spec
// ============================================================================

const spec = oats.object({
  info: oats.info({ title: 'Users API', version: '1.0.0' }),
  paths: oats.paths({
    '/users': oats.path({
      get: oats.operation({
        responses: oats.responses({
          200: {
            description: 'List users',
            content: oats.json({
              schema: ts.array(ts.robject({ id: ts.string(), name: ts.string() })),
            }),
          },
        }),
      }),
      post: oats.operation({
        requestBody: oats.requestBody({
          content: oats.json({
            schema: ts.robject({ name: ts.string(), email: ts.string() }),
          }),
        }),
        responses: oats.responses({
          201: {
            description: 'User created',
            content: oats.json({
              schema: ts.robject({ id: ts.string() }),
            }),
          },
        }),
      }),
    }),
  }),
});

test('oats.object builds full spec with _T', () => {
  type Openapi = typeof spec.openapi;
  type GetUsers =
    (typeof spec.paths)['/users']['get']['responses']['200']['content']['application/json']['_T'];
  type PostUsersBody =
    (typeof spec.paths)['/users']['post']['requestBody']['content']['application/json']['_T'];
  type PostUsersResponse =
    (typeof spec.paths)['/users']['post']['responses']['201']['content']['application/json']['_T'];

  expectTypeOf<Openapi>().toEqualTypeOf<string>();
  expectTypeOf<GetUsers[number]>().toMatchObjectType<{ id: string; name: string }>();
  expectTypeOf<PostUsersBody>().toMatchObjectType<{ name: string; email: string }>();
  expectTypeOf<PostUsersResponse>().toMatchObjectType<{ id: string }>();
});
