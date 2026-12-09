import * as clack from '@clack/prompts';
import { describe, expect, it, vi } from 'vitest';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { IntegrationSettingsError } from './integrations/settings_errors.ts';
import { reportingSettingsErrors } from './run_cli_command.ts';

vi.mock('@clack/prompts', () => ({ log: { error: vi.fn() } }));

/** The outcome of running a command that throws `error`, or completes when it is `null`. */
async function outcome(error: Error | null): Promise<unknown> {
  vi.mocked(clack.log.error).mockClear();
  const command = reportingSettingsErrors(async () => {
    if (error !== null) {
      throw error;
    }
  });
  const result = await command(undefined).then(
    () => 'completed',
    (thrown: unknown) =>
      GracefulExitError.is(thrown) ? { exit: thrown.exitCode } : (thrown as Error).message,
  );
  return { result, printed: vi.mocked(clack.log.error).mock.calls.map(([message]) => message) };
}

describe('reportingSettingsErrors', () => {
  it('reports integration settings errors and preserves other outcomes', async () => {
    const settings = new IntegrationSettingsError('clickhouse', [
      { pointer: '/compatibility', message: 'String does not match pattern.' },
    ]);
    expect({
      settings: await outcome(settings),
      other: await outcome(new Error('unrelated')),
      completed: await outcome(null),
    }).toEqual({
      settings: {
        result: { exit: 1 },
        printed: [
          'integrations.installed.clickhouse: /compatibility: String does not match pattern.',
        ],
      },
      other: { result: 'unrelated', printed: [] },
      completed: { result: 'completed', printed: [] },
    });
  });
});
