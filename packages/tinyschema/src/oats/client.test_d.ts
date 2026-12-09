import { expectTypeOf, test } from 'vitest';
import { ts } from '@noemata/tinyschema';
import { oats } from './oats.ts';
import type {
  Client,
  ClientResponseOf,
  ClientRequestOptions,
  HasRequiredOptions,
} from './types.ts';

const userSpec = oats.object({
  info: oats.info({ title: 'Users API', version: '1.0.0' }),
  paths: oats.paths({
    '/users': oats.path({
      get: oats.operation({
        parameters: [
          oats.parameter({ name: 'page', in: 'query', required: true }),
          oats.parameter({ name: 'limit', in: 'query', required: true }),
        ],
        responses: oats.responses({
          200: {
            description: 'List of users',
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
          required: true,
        }),
        responses: oats.responses({
          201: {
            description: 'User created',
            content: oats.json({
              schema: ts.robject({ id: ts.string() }),
            }),
          },
          400: {
            description: 'Bad request',
            content: oats.json({
              schema: ts.robject({ error: ts.string() }),
            }),
          },
        }),
      }),
    }),
    '/users/{id}': oats.path({
      get: oats.operation({
        parameters: [oats.parameter({ name: 'id', in: 'path' })],
        responses: oats.responses({
          200: {
            description: 'User details',
            content: oats.json({
              schema: ts.robject({
                id: ts.string(),
                name: ts.string(),
                email: ts.string(),
              }),
            }),
          },
          404: {
            description: 'User not found',
            content: oats.json({
              schema: ts.robject({ error: ts.string() }),
            }),
          },
        }),
      }),
      put: oats.operation({
        parameters: [oats.parameter({ name: 'id', in: 'path' })],
        requestBody: oats.requestBody({
          content: oats.json({
            schema: ts.robject({ name: ts.string() }),
          }),
        }),
        responses: oats.responses({
          200: {
            description: 'User updated',
            content: oats.json({
              schema: ts.robject({ id: ts.string(), name: ts.string() }),
            }),
          },
        }),
      }),
      delete: oats.operation({
        parameters: [oats.parameter({ name: 'id', in: 'path' })],
        responses: oats.responses({
          204: {
            description: 'User deleted',
          },
        }),
      }),
    }),
  }),
});

type UserClient = Client<typeof userSpec>;

declare const client: UserClient;

test('client methods constrain paths', () => {
  // client.get should only accept paths that have GET defined
  type GetPaths = Parameters<UserClient['get']>[0];
  expectTypeOf<GetPaths>().toEqualTypeOf<'/users' | '/users/{id}'>();

  // client.post should only accept paths that have POST defined
  type PostPaths = Parameters<UserClient['post']>[0];
  expectTypeOf<PostPaths>().toEqualTypeOf<'/users'>();

  // client.put should only accept paths that have PUT defined
  type PutPaths = Parameters<UserClient['put']>[0];
  expectTypeOf<PutPaths>().toEqualTypeOf<'/users/{id}'>();

  // client.delete should only accept paths that have DELETE defined
  type DeletePaths = Parameters<UserClient['delete']>[0];
  expectTypeOf<DeletePaths>().toEqualTypeOf<'/users/{id}'>();
});

type SimpleOperation = {
  responses: {
    200: { content: { 'application/json': { _T: { id: string } } } };
    404: { content: { 'application/json': { _T: { error: string } } } };
  };
};

test('throwHttpErrors=true (default) only includes 2xx/3xx responses', () => {
  type SuccessOnly = ClientResponseOf<SimpleOperation>;
  const _response: SuccessOnly = {} as any;
  expectTypeOf<SuccessOnly['status']>().toEqualTypeOf<200>();
  if (_response.status === 200) {
    type Data200 = typeof _response.data;
    expectTypeOf<Data200>().toExtend<{ id: string }>();
    expectTypeOf<{ id: string }>().toExtend<Data200>();
  }
});

test('throwHttpErrors=false includes all status codes', () => {
  type AllResponses = ClientResponseOf<SimpleOperation, false>;
  const _response: AllResponses = {} as any;
  expectTypeOf<AllResponses['status']>().toEqualTypeOf<200 | 404>();
  if (_response.status === 200) {
    type Data200 = typeof _response.data;
    expectTypeOf<Data200>().toExtend<{ id: string }>();
    expectTypeOf<{ id: string }>().toExtend<Data200>();
  }
  if (_response.status === 404) {
    type Data404 = typeof _response.data;
    expectTypeOf<Data404>().toExtend<{ error: string }>();
    expectTypeOf<{ error: string }>().toExtend<Data404>();
  }
});

type UserOperation = (typeof userSpec.paths)['/users/{id}']['get'];

test('throwHttpErrors=true filters out 404 from spec operation', () => {
  type SuccessResponse = ClientResponseOf<UserOperation>;
  const _response: SuccessResponse = {} as any;
  expectTypeOf<SuccessResponse['status']>().toEqualTypeOf<200>();
  if (_response.status === 200) {
    type Data200 = typeof _response.data;
    expectTypeOf<Data200>().toExtend<{ id: string; name: string; email: string }>();
    expectTypeOf<{ id: string; name: string; email: string }>().toExtend<Data200>();
  }
});

test('throwHttpErrors=false preserves all status codes from spec operation', () => {
  type AllResponses = ClientResponseOf<UserOperation, false>;
  const _response: AllResponses = {} as any;
  expectTypeOf<AllResponses['status']>().toEqualTypeOf<200 | 404>();
  if (_response.status === 200) {
    type Data200 = typeof _response.data;
    expectTypeOf<Data200>().toExtend<{ id: string; name: string; email: string }>();
    expectTypeOf<{ id: string; name: string; email: string }>().toExtend<Data200>();
  }
  if (_response.status === 404) {
    type Data404 = typeof _response.data;
    expectTypeOf<Data404>().toExtend<{ error: string }>();
    expectTypeOf<{ error: string }>().toExtend<Data404>();
  }
});

async function validateClientUsageDefault() {
  // GET /users - only success responses, errors throw
  const usersResponse = await client.get('/users', {
    query: { page: '1', limit: '10' },
  });
  const userName: string = usersResponse.data[0].name;

  // POST /users - only 201 in response type (400 throws)
  const createResponse = await client.post('/users', {
    json: { name: 'John', email: 'john@example.com' },
  });
  const newId: string = createResponse.data.id;

  // GET /users/{id} - only 200 in response type (404 throws)
  const userResponse = await client.get('/users/{id}', {
    path: { id: '123' },
  });
  const email: string = userResponse.data.email;

  // PUT /users/{id} - requires both path params AND json body
  const updateResponse = await client.put('/users/{id}', {
    path: { id: '123' },
    json: { name: 'Jane' },
  });
  const updatedName: string = updateResponse.data.name;

  // DELETE /users/{id} - 204 no content
  const deleteResponse = await client.delete('/users/{id}', {
    path: { id: '123' },
  });
  const _noContent: undefined = deleteResponse.data;
}

async function validateClientUsageNoThrow() {
  // POST /users - can narrow by status code for success vs error
  const createResponse = await client.post('/users', {
    json: { name: 'John', email: 'john@example.com' },
    throwHttpErrors: false,
  });
  if (createResponse.status === 201) {
    const newId: string = createResponse.data.id;
  } else if (createResponse.status === 400) {
    const errorMsg: string = createResponse.data.error;
  }

  // GET /users/{id} - narrow by 200 vs 404
  const userResponse = await client.get('/users/{id}', {
    path: { id: '123' },
    throwHttpErrors: false,
  });
  if (userResponse.status === 200) {
    const email: string = userResponse.data.email;
  } else if (userResponse.status === 404) {
    const error: string = userResponse.data.error;
  }
}

test('client rejects invalid paths', () => {
  type GetPaths = Parameters<UserClient['get']>[0];
  type PostPaths = Parameters<UserClient['post']>[0];

  expectTypeOf<'/invalid'>().not.toExtend<GetPaths>();
  expectTypeOf<'/users/{id}'>().not.toExtend<PostPaths>();
});

test('client options are required when needed', () => {
  type GetUserOp = (typeof userSpec.paths)['/users/{id}']['get'];
  type GetUsersOp = (typeof userSpec.paths)['/users']['get'];
  type PutUserOp = (typeof userSpec.paths)['/users/{id}']['put'];

  type GetUserOptions = ClientRequestOptions<GetUserOp>;
  type GetUsersOptions = ClientRequestOptions<GetUsersOp>;
  type PutUserOptions = ClientRequestOptions<PutUserOp>;

  expectTypeOf<GetUserOptions>().toExtend<{ path: { id: string } }>();
  expectTypeOf<{ path: { id: string } }>().toExtend<GetUserOptions>();
  expectTypeOf<GetUsersOptions>().toExtend<{ query: { page: string; limit: string } }>();
  expectTypeOf<{ query: { page: string; limit: string } }>().toExtend<GetUsersOptions>();
  expectTypeOf<PutUserOptions>().toExtend<{ path: { id: string }; json: { name: string } }>();
  expectTypeOf<{ path: { id: string }; json: { name: string } }>().toExtend<PutUserOptions>();

  // throwHttpErrors is always optional
  expectTypeOf<GetUserOptions>().toExtend<{ throwHttpErrors?: boolean }>();
});

test('optional query parameters keep the query and options bags optional', () => {
  const operation = oats.operation({
    parameters: [oats.parameter({ name: 'filter', in: 'query', required: false })],
  });
  type Options = ClientRequestOptions<typeof operation>;

  expectTypeOf<Options>().toExtend<{ query?: { filter?: string } }>();
  expectTypeOf<{}>().toExtend<Options>();
  expectTypeOf<HasRequiredOptions<typeof operation>>().toEqualTypeOf<false>();
  expectTypeOf<Options>().not.toExtend<{ query: { filter: string } }>();
});

test('an event-stream response yields the events of its schema', () => {
  const eventSpec = oats.object({
    info: oats.info({ title: 'Events API', version: '1.0.0' }),
    paths: oats.paths({
      '/changes': oats.path({
        get: oats.operation({
          responses: oats.responses({
            200: {
              content: oats.eventStream({
                schema: ts.oneOf([
                  ts.robject({ changed: ts.robject({ paths: ts.array(ts.string()) }) }),
                  ts.robject({ ready: ts.robject({ head: ts.string() }) }),
                ]),
              }),
            },
          }),
        }),
      }),
    }),
  });

  type Response = ClientResponseOf<(typeof eventSpec)['paths']['/changes']['get']>;
  type Events = AsyncIterable<{ changed: { paths: string[] } } | { ready: { head: string } }>;
  expectTypeOf<Response['status']>().toEqualTypeOf<200>();
  expectTypeOf<Response['data']>().toExtend<Events>();
  expectTypeOf<Events>().toExtend<Response['data']>();
});

test('a request that accepts Arrow reads the bytes of the Arrow content', () => {
  const tableSpec = oats.object({
    info: oats.info({ title: 'Tables API', version: '1.0.0' }),
    paths: oats.paths({
      '/rows': oats.path({
        post: oats.operation({
          responses: oats.responses({
            200: {
              content: {
                ...oats.eventStream({ schema: ts.robject({ log: ts.string() }) }),
                ...oats.arrow(),
              },
            },
          }),
        }),
      }),
    }),
  });

  type Operation = (typeof tableSpec)['paths']['/rows']['post'];
  type Default = ClientResponseOf<Operation>;
  type Arrow = ClientResponseOf<Operation, true, 'application/vnd.apache.arrow.stream'>;
  expectTypeOf<Default['data']>().toExtend<AsyncIterable<{ log: string }>>();
  expectTypeOf<AsyncIterable<{ log: string }>>().toExtend<Default['data']>();
  expectTypeOf<Arrow['data']>().toEqualTypeOf<ArrayBuffer>();
});
