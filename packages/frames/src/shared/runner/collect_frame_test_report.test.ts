import { expect, test } from 'vitest';
import { config as rxjsConfig } from 'rxjs';
import { collectFrameTestReport } from './collect_frame_test_report.ts';

test('captures escaped errors once and includes callbacks queued during teardown', async () => {
  const handler = rxjsConfig.onUnhandledError;
  const listeners = process.listeners('unhandledRejection');
  const report = await collectFrameTestReport(2, async () => {
    const error = new Error('escaped');
    rxjsConfig.onUnhandledError!(error);
    rxjsConfig.onUnhandledError!(error);
    process.emit('unhandledRejection', new Error('rejected'), Promise.resolve());
    setTimeout(() => rxjsConfig.onUnhandledError!(new Error('teardown')), 0);
    return [];
  });
  expect(report).toEqual({
    ok: false,
    outcomes: [],
    unhandledErrors: ['escaped', 'rejected', 'teardown'],
  });
  expect(rxjsConfig.onUnhandledError).toBe(handler);
  expect(process.listeners('unhandledRejection')).toEqual(listeners);
});

test('restores handlers when the suite throws', async () => {
  const handler = rxjsConfig.onUnhandledError;
  const listeners = process.listeners('unhandledRejection');
  await expect(
    collectFrameTestReport(2, async () => {
      throw new Error('setup failed');
    }),
  ).rejects.toThrow('setup failed');
  expect(rxjsConfig.onUnhandledError).toBe(handler);
  expect(process.listeners('unhandledRejection')).toEqual(listeners);
});
