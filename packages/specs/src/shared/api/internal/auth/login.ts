import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import {
  defaultErrorResponsesForUnauthenticatedEndpoints,
  forbiddenErrorResponse,
  unauthorizedErrorResponse,
} from '../../common/errors.ts';

export const LoginSpec = oats.path({
  description: 'Login to Noemata using basic auth',
  post: oats.operation({
    requestBody: oats.requestBody({
      content: oats.json({
        schema: ts.robject(
          {
            basic: ts.robject({
              username: ts.string(),
              password: ts.string(),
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
          schema: ts.robject({
            acknowledged: ts.boolean(true),
          }),
        }),
      }),
      ...defaultErrorResponsesForUnauthenticatedEndpoints,
      ...unauthorizedErrorResponse,
      ...forbiddenErrorResponse,
    }),
  }),
});
