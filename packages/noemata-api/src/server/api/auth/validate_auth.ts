import { DBAuthValidationError } from '@noemata/client/auth/errors.ts';
import type { DBChannel } from '@noemata/client/types.ts';
import type { AnyAuth } from '@noemata/specs/model/auth/auth.ts';
import {
  ForbiddenError,
  InternalError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '@noemata/tinyschema/oats';

export async function validateAuth(
  channel: DBChannel,
  auth: AnyAuth,
  database: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    await channel.as({ auth, database }).auth.validate(signal);
  } catch (error) {
    signal.throwIfAborted();
    if (DBAuthValidationError.is(error)) {
      switch (error.code) {
        case 'db_unavailable':
          throw new ServiceUnavailableError({ cause: error });
        case 'forbidden':
          throw new ForbiddenError({ cause: error });
        case 'invalid_credentials':
        case 'unauthorized':
          throw new UnauthorizedError({ cause: error });
      }
    }
    throw new InternalError({ cause: error });
  }
}
