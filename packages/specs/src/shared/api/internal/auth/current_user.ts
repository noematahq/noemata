import { ts } from '@noemata/tinyschema';
import { oats } from '@noemata/tinyschema/oats';
import { defaultErrorResponses } from '../../common/errors.ts';

export interface CurrentUserResponse {
  user: { username: string };
}

export const currentUserResponseSchema = ts.exact<CurrentUserResponse>()(
  ts.def(
    'CurrentUser',
    ts.robject({
      user: ts.robject({ username: ts.string() }),
    }),
  ),
);

export const CurrentUserSpec = oats.path({
  description: 'Get currently logged in user (if any)',
  get: oats.operation({
    responses: oats.responses({
      '200': oats.response({
        content: oats.json({
          schema: currentUserResponseSchema,
        }),
      }),
      ...defaultErrorResponses,
    }),
  }),
});
