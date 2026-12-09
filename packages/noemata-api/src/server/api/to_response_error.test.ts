import { errorCodes } from 'fastify';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_DENIED,
  ClickHouseServerError,
} from '@noemata/clickhouse/shared/clickhouse_errors.ts';
import { ConflictError } from '@noemata/tinyschema/oats';
import { toResponseError } from './to_response_error.ts';

describe('toResponseError', () => {
  it('returns a ResponseError unchanged', () => {
    const conflict = new ConflictError('Stale', { details: { hash: 'abc' } });

    expect(toResponseError(conflict)).toBe(conflict);
  });

  it.each([
    [new errorCodes.FST_ERR_VALIDATION('body/take Instance does not match'), 'bad_request', 400],
    [new errorCodes.FST_ERR_CTP_INVALID_JSON_BODY(), 'bad_request', 400],
    [new errorCodes.FST_ERR_CTP_BODY_TOO_LARGE(), 'payload_too_large', 413],
    [new errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE('text/csv'), 'unsupported_media_type', 415],
    [Object.assign(new Error('Range Not Satisfiable'), { statusCode: 416 }), 'bad_request', 400],
    [Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }), 'internal', 500],
    [new Error('Unexpected'), 'internal', 500],
  ])('maps %s to the API error for its status', (error, code, statusCode) => {
    const response = toResponseError(error);

    expect({
      code: response.code,
      statusCode: response.statusCode,
      message: response.message,
      cause: response.cause,
    }).toEqual({ code, statusCode, message: error.message, cause: error });
  });

  it("maps a missing ClickHouse grant to a 403 with ClickHouse's message, also inside a bulk error", () => {
    const denied = new ClickHouseServerError({
      code: ACCESS_DENIED,
      type: 'ACCESS_DENIED',
      message:
        "reader: Not enough privileges. To execute this query, it's necessary to have the grant SELECT ON noemata.noemata_file_versions. ",
    });
    const response = toResponseError(
      new AggregateError([denied, denied], '2 operations failed in bulk'),
    );

    expect({
      code: response.code,
      statusCode: response.statusCode,
      message: response.message,
    }).toEqual({
      code: 'forbidden',
      statusCode: 403,
      message:
        "reader: Not enough privileges. To execute this query, it's necessary to have the grant SELECT ON noemata.noemata_file_versions.",
    });
  });
});
