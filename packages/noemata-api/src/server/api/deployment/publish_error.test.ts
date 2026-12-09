import { describe, expect, it } from 'vitest';
import { ResponseError } from '@noemata/tinyschema/oats';
import {
  MissingResourceGrantsError,
  ResourceInstallLockLostError,
  ResourceStepError,
  TableAdoptionRequiredError,
} from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { publishErrorOf } from './publish_error.ts';

/** The status code and message the API returns for `error`. */
function responseOf(error: Error): { status: number; message: string } {
  const mapped = publishErrorOf(error);
  if (!(mapped instanceof ResponseError)) {
    throw new Error(`Expected a response error for ${error.name}`);
  }
  return { status: mapped.statusCode, message: mapped.message };
}

const step = (table: string) =>
  new ResourceStepError(table, 'logs.resources.json#by_pod', 'Create the rollup table', {
    cause: new Error('Code: 241. MEMORY_LIMIT_EXCEEDED'),
  });

describe('publishErrorOf', () => {
  it('names `noemata resource reinstall` for an installation that stopped', () => {
    const reinstall = expect.stringContaining('Run `noemata resource reinstall`');
    expect({
      step: responseOf(step('default.otel_logs')),
      steps: responseOf(
        new AggregateError([step('default.otel_logs'), step('default.otel_traces')]),
      ),
      lost: responseOf(new ResourceInstallLockLostError('noemata')),
    }).toEqual({
      step: {
        status: 500,
        message: expect.stringMatching(
          /^Installing "logs\.resources\.json#by_pod" on default\.otel_logs failed .* Publish again to resume the installation\. If the revision is already served/,
        ),
      },
      steps: {
        status: 500,
        message: expect.stringMatching(/default\.otel_logs failed .* default\.otel_traces failed/),
      },
      lost: { status: 409, message: reinstall },
    });
    expect(responseOf(step('default.otel_logs')).message).toEqual(reinstall);
  });

  it('asks for the missing grants, and keeps the CLI remedy of a refused adoption', () => {
    expect({
      grants: responseOf(
        new MissingResourceGrantsError('jane', new Map([['default.otel_logs', ['ALTER']]])),
      ),
      adoption: responseOf(new TableAdoptionRequiredError('noemata', ['default.otel_logs'])),
    }).toEqual({
      grants: {
        status: 403,
        message:
          'The ClickHouse user "jane" cannot install the declared resources. Missing grants: ALTER on default.otel_logs. Ask a ClickHouse administrator to grant them to "jane", then publish again.',
      },
      adoption: { status: 400, message: expect.stringContaining('`--adopt-tables`') },
    });
  });
});
