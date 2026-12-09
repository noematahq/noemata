## API

For our endpoints, we use `fastify` and `@noemata/tinyschema`. In principle, all routes should be based on OpenAPI docs, written using `@noemata/tinyschema/oats`. Here's an example:

```ts
export const LoginSpec = oats.path({
  description: 'Login to Noemata using basic auth',
  post: oats.operation({
    requestBody: oats.requestBody({
      content: oats.json({
        schema: schema.robject(
          {
            basic: schema.robject({
              username: schema.string(),
              password: schema.string(),
            }),
          },
          { description: 'Basic auth credentials' },
        ),
      }),
    }),
    responses: oats.responses({
      '200': oats.response({
        description: 'Login succeeded',
        content: oats.json({
          schema: schema.robject({
            acknowledged: schema.boolean(true),
          }),
        }),
      }),
      ...defaultErrorResponsesForUnauthenticatedEndpoints,
    }),
  }),
});
```

You can then implement this route as follows:

```ts
server.api.post(
  '/internal/login',
  { spec: LoginSpec.post },
  ({ body: _body, params: _params, query: _query }, response) => {
    return response.reply(200).json({ acknowledged: true });
  },
);
```
