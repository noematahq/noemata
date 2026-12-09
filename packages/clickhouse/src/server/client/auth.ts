import { ClickHouseError } from '@clickhouse/client';
import type { DBClientAuth } from '@noemata/client/auth/db_client_auth.ts';
import { DBAuthValidationError } from '@noemata/client/auth/errors.ts';
import {
  isAuthenticationFailedError,
  isAccessDeniedError,
} from '../../shared/clickhouse_errors.ts';
import type { ClickHouseClientLike } from '../../shared/db/clickhouse_client_like.ts';

function isInvalidCredentialsError(error: ClickHouseError): boolean {
  return (
    isAuthenticationFailedError(error) ||
    /AUTHENTICATION_FAILED/i.test(error.message) ||
    /password is incorrect/i.test(error.message) ||
    /invalid credentials/i.test(error.message)
  );
}

function isForbiddenError(error: ClickHouseError): boolean {
  return (
    isAccessDeniedError(error) ||
    /NOT_ENOUGH_PRIVILEGES/i.test(error.message) ||
    /access denied/i.test(error.message) ||
    /insufficient privileges/i.test(error.message)
  );
}

export class ClickHouseClientAuth implements DBClientAuth {
  private readonly client: ClickHouseClientLike;
  constructor(client: ClickHouseClientLike) {
    this.client = client;
  }

  async validate(signal: AbortSignal | null): Promise<void> {
    signal?.throwIfAborted();
    try {
      const result = await this.client.query({
        query: 'SELECT 1',
        format: 'TabSeparated',
        abort_signal: signal ?? undefined,
      });
      if ((await result.text()).trim() !== '1') {
        throw new DBAuthValidationError({ code: 'db_unavailable' });
      }
      signal?.throwIfAborted();
    } catch (error) {
      signal?.throwIfAborted();
      if (DBAuthValidationError.is(error)) {
        throw error;
      }
      if (error instanceof ClickHouseError) {
        if (isInvalidCredentialsError(error)) {
          throw new DBAuthValidationError({ code: 'invalid_credentials' }, { cause: error });
        }
        if (isForbiddenError(error)) {
          throw new DBAuthValidationError({ code: 'forbidden' }, { cause: error });
        }
      }
      throw new DBAuthValidationError({ code: 'db_unavailable' }, { cause: error });
    }
  }
}
