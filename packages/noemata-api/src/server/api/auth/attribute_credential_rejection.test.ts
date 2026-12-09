import { describe, expect, it } from 'vitest';
import {
  AUTHENTICATION_FAILED,
  ClickHouseServerError,
} from '@noemata/clickhouse/shared/clickhouse_errors.ts';
import { ServiceUnavailableError, UnauthorizedError } from '@noemata/tinyschema/oats';
import { toResponseError } from '../to_response_error.ts';
import { attributeCredentialRejection } from './attribute_credential_rejection.ts';

const rejected = new ClickHouseServerError({
  code: AUTHENTICATION_FAILED,
  type: 'AUTHENTICATION_FAILED',
  message: 'svc: Authentication failed: password is incorrect, or there is no user with such name.',
});

const SERVER_REJECTED =
  '500 ClickHouse rejected the credentials that the server connects with: svc: Authentication failed: password is incorrect, or there is no user with such name.';

/** Whether ClickHouse accepts the credentials of the request. */
type Check = 'accepted' | 'rejected';

/** The status and message the API sends for a route error. */
async function answer(
  error: unknown,
  {
    connectsAsInstanceIdentity = false,
    check = 'accepted',
  }: { connectsAsInstanceIdentity?: boolean; check?: Check },
) {
  const attributed = await attributeCredentialRejection(error, {
    connectsAsInstanceIdentity: () => connectsAsInstanceIdentity,
    validateRequestAuth: async () => {
      if (check === 'rejected') {
        throw new UnauthorizedError();
      }
    },
  });
  const { statusCode, message } = toResponseError(attributed);
  return `${statusCode} ${message}`;
}

describe('attributeCredentialRejection', () => {
  it("answers 401 when ClickHouse rejects the request's credentials, also inside a bulk error or a cause", async () => {
    const thrown = [
      rejected,
      new AggregateError([rejected, rejected], '2 operations failed in bulk'),
      new Error('Could not list the draft', { cause: rejected }),
    ];
    expect(await Promise.all(thrown.map((error) => answer(error, { check: 'rejected' })))).toEqual([
      '401 Unauthorized',
      '401 Unauthorized',
      '401 Unauthorized',
    ]);
  });

  it("answers 500 naming the server's credentials when ClickHouse accepts the request's, or when the request's statements run as the instance identity", async () => {
    expect([
      await answer(rejected, { check: 'accepted' }),
      await answer(rejected, { connectsAsInstanceIdentity: true, check: 'rejected' }),
    ]).toEqual([SERVER_REJECTED, SERVER_REJECTED]);
  });

  it('keeps the error when the check itself fails', async () => {
    const attributed = await attributeCredentialRejection(rejected, {
      connectsAsInstanceIdentity: () => false,
      validateRequestAuth: async () => {
        throw new ServiceUnavailableError();
      },
    });
    expect(attributed).toBe(rejected);
  });

  it('returns any other error unchanged, without checking the credentials', async () => {
    const error = new Error('Unknown table');
    let checked = false;
    const attributed = await attributeCredentialRejection(error, {
      connectsAsInstanceIdentity: () => false,
      validateRequestAuth: async () => {
        checked = true;
      },
    });
    expect({ same: attributed === error, checked }).toEqual({ same: true, checked: false });
  });
});
