import { afterEach, assert, describe, expect, it } from 'vitest';
import { decodeStepValue } from '../workflows/runtime/step_value_codec.ts';
import { expectTable } from '../values/lift.ts';
import { effectHarness } from './testing/effect_harness.ts';

const harnesses: ReturnType<typeof effectHarness>[] = [];
afterEach(() => {
  for (const h of harnesses.splice(0)) {
    h.controller.abort();
  }
});
describe('assert compiler', () => {
  it.each([null, ''])('preserves the input on successful SQL: %s', async (message) => {
    const h = effectHarness(null);
    harnesses.push(h);
    const rows = [{ id: 7, message }];
    const result = await h.run([{ '@expr/from_rows': rows }, { '@expr/assert': 'message' }]);
    assert('completed' in result);
    expect(expectTable(decodeStepValue(result.completed.outputs[1])).toRecords()).toEqual(rows);
  });
  it('does not shadow an input column with the projected error alias', async () => {
    const h = effectHarness(null);
    harnesses.push(h);
    const result = await h.run([
      { '@expr/from_rows': [{ assertion_error: 'reported failure' }] },
      { '@expr/assert': 'assertion_error' },
    ]);
    assert('failed' in result);
    expect(String(result.failed.error)).toContain('reported failure');
  });

  it.each(['Provider rejected request', false, 0])(
    'fails without running subsequent effects: %s',
    async (message) => {
      const h = effectHarness(null);
      harnesses.push(h);
      const result = await h.run([
        { '@expr/assert': { from: { '@expr/from_rows': [{ message }] }, error: 'message' } },
        { '@expr/log': { message: 'must not run' } },
      ]);
      assert('failed' in result);
      expect(String(result.failed.error)).toContain(
        typeof message === 'string' ? message : 'string or NULL',
      );
    },
  );
});
