import { expect, it } from 'vitest';
import { HTTPEffectError } from '@noemata/frames/shared/effects/http_errors.ts';
import { AssertionFailedError } from '@noemata/frames/shared/effects/assert_errors.ts';
import { connectorFailureMessage } from './connector_failure_message.ts';

it('unwraps fixed HTTP diagnostics and withholds arbitrary SQL and error values', () => {
  expect([
    connectorFailureMessage(
      new Error('private source', {
        cause: new AggregateError([new HTTPEffectError('status', 403)]),
      }),
    ),
    connectorFailureMessage(new AssertionFailedError('private response')),
    connectorFailureMessage(new Error('private token')),
  ]).toEqual([
    '@expr/http: The server returned a non-success status or a redirected response. Only direct 2xx responses are accepted. HTTP status: 403.',
    'The connector response failed its SQL assertion. Check provider permissions and request parameters.',
    'Connector test failed. Check the input, credential availability, HTTP host permissions, and provider acceptance. Response bodies and expression errors are withheld because they can contain credentials.',
  ]);
});
