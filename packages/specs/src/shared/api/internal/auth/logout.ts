import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import { defaultErrorResponses } from '../../common/errors.ts';

export const LogoutSpec = oats.path({
  description: 'Logout from Noemata, clearing the session cookie',
  post: oats.operation({
    responses: oats.responses({
      '200': oats.response({
        description: 'Logout succeeded',
        content: oats.json({
          schema: ts.robject({
            acknowledged: ts.boolean(true),
          }),
        }),
      }),
      ...defaultErrorResponses,
    }),
  }),
});
