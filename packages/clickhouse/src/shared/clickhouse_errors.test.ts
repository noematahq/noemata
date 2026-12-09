import { ClickHouseError as NodeClickHouseError } from '@clickhouse/client';
import { ClickHouseError as WebClickHouseError } from '@clickhouse/client-web';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_DENIED,
  AUTHENTICATION_FAILED,
  ClickHouseServerError,
  DATABASE_NOT_FOUND,
  isAccessDeniedError,
  isAuthenticationFailedError,
  isDatabaseNotFoundError,
  isKeeperBadVersionError,
  isKeeperNodeExistsError,
  isSettingConstraintViolationError,
  isTableNotFoundError,
  KEEPER_EXCEPTION,
  SETTING_CONSTRAINT_VIOLATION,
  TABLE_NOT_FOUND,
} from './clickhouse_errors.ts';

const guards = {
  isTableNotFoundError,
  isDatabaseNotFoundError,
  isAccessDeniedError,
  isAuthenticationFailedError,
  isKeeperNodeExistsError,
  isKeeperBadVersionError,
  isSettingConstraintViolationError,
};

const cases = [
  { code: TABLE_NOT_FOUND, message: 'Unknown table' },
  { code: DATABASE_NOT_FOUND, message: 'Unknown database' },
  { code: ACCESS_DENIED, message: 'Not enough privileges' },
  { code: AUTHENTICATION_FAILED, message: 'Authentication failed' },
  { code: KEEPER_EXCEPTION, message: 'Coordination error: Node exists' },
  { code: KEEPER_EXCEPTION, message: 'Coordination error: Bad version' },
  { code: SETTING_CONSTRAINT_VIOLATION, message: "Setting 'enable_analyzer' cannot be disabled" },
];

/** Which guards accept each error, keyed by the error's message. */
function matches(create: (code: string, message: string) => unknown): Record<string, string[]> {
  return Object.fromEntries(
    cases.map(({ code, message }) => {
      const error = create(code, message);
      return [
        message,
        Object.entries(guards)
          .filter(([, guard]) => guard(error))
          .map(([name]) => name),
      ];
    }),
  );
}

const expected = {
  'Unknown table': ['isTableNotFoundError'],
  'Unknown database': ['isDatabaseNotFoundError'],
  'Not enough privileges': ['isAccessDeniedError'],
  'Authentication failed': ['isAuthenticationFailedError'],
  'Coordination error: Node exists': ['isKeeperNodeExistsError'],
  'Coordination error: Bad version': ['isKeeperBadVersionError'],
  "Setting 'enable_analyzer' cannot be disabled": ['isSettingConstraintViolationError'],
};

describe('ClickHouse error guards', () => {
  it('recognize errors thrown by the Node client', () => {
    expect(
      matches((code, message) => new NodeClickHouseError({ code, message, type: undefined })),
    ).toEqual(expected);
  });

  it('recognize errors thrown by the Web client', () => {
    expect(
      matches((code, message) => new WebClickHouseError({ code, message, type: undefined })),
    ).toEqual(expected);
  });

  it('reject Node system errors and plain objects', () => {
    const systemError = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(Object.values(guards).some((guard) => guard(systemError))).toBe(false);
    expect(isTableNotFoundError({ code: TABLE_NOT_FOUND, message: 'Unknown table' })).toBe(false);
  });
});

describe('ClickHouseServerError.parse', () => {
  it('reads the innermost exception of a cluster-wrapped error', () => {
    const text =
      'Code: 57. DB::Exception: There was an error on [host:9000]: Code: 57. DB::Exception: Table default.t (2) already exists. (TABLE_ALREADY_EXISTS) (version 26.8.1.2041 (official build)). (TABLE_ALREADY_EXISTS) (version 26.8.1.2041 (official build))';
    const error = ClickHouseServerError.parse(text);
    expect(error && { ...error, message: error.message }).toEqual({
      name: 'ClickHouseServerError',
      code: '57',
      type: 'TABLE_ALREADY_EXISTS',
      message: 'Table default.t (2) already exists. ',
    });
  });

  it('returns undefined for text that is not a ClickHouse exception', () => {
    expect(ClickHouseServerError.parse('<html>502 Bad Gateway</html>')).toBeUndefined();
  });

  it('is recognized by the code guards', () => {
    expect(
      isTableNotFoundError(
        ClickHouseServerError.parse('Code: 60. DB::Exception: Unknown table. (UNKNOWN_TABLE)'),
      ),
    ).toBe(true);
  });
});
