import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMissingEnvError } from '../services/service_start.ts';
import { resolveCurrentUser } from './current_user.ts';

/** The current user, or the names of the variables that are missing. */
function resolve(username: string | undefined, password: string | undefined): unknown {
  vi.stubEnv('NOEMATA_USERNAME', username);
  vi.stubEnv('NOEMATA_PASSWORD', password);
  try {
    return resolveCurrentUser();
  } catch (error) {
    if (!isMissingEnvError(error)) {
      throw error;
    }
    return error.variables;
  }
}

describe('resolveCurrentUser', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reads both variables and accepts an empty password', () => {
    expect({
      named: resolve('jane', 's3cret'),
      emptyPassword: resolve('default', ''),
    }).toEqual({
      named: { username: 'jane', password: 's3cret' },
      emptyPassword: { username: 'default', password: '' },
    });
  });

  it('names each variable that is missing', () => {
    expect({
      neither: resolve(undefined, undefined),
      noPassword: resolve('jane', undefined),
      emptyUsername: resolve('', 'x'),
    }).toEqual({
      neither: ['NOEMATA_USERNAME', 'NOEMATA_PASSWORD'],
      noPassword: ['NOEMATA_PASSWORD'],
      emptyUsername: ['NOEMATA_USERNAME'],
    });
  });
});
