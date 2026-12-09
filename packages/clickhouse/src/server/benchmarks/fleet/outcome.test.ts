import { expect, test } from 'vitest';
import { encodeArrowIPC } from '@noemata/table/arrow_ipc.ts';
import { Table } from '@noemata/table/table.ts';
import { outcomeDigest } from './outcome.ts';

function ipc(values: number[]): Uint8Array {
  return encodeArrowIPC(Table.fromArrays({ value: values }).toArrow());
}

function outcome(state: Uint8Array, records: unknown[] = []) {
  return { records, metrics: [], state };
}

test('the digest reads Arrow IPC bytes as rows', () => {
  const state = ipc([1, 2]);
  // The same bytes at another offset of another buffer.
  const shifted = new Uint8Array(state.byteLength + 8);
  shifted.set(state, 8);
  expect(outcomeDigest(outcome(shifted.subarray(8)), ['a'])).toBe(
    outcomeDigest(outcome(state), ['a']),
  );
  expect(outcomeDigest(outcome(ipc([1, 3])), ['a'])).not.toBe(outcomeDigest(outcome(state), ['a']));
});

test('the digest ignores the order of emitted records', () => {
  const state = ipc([1]);
  const records = [{ eventId: 'a' }, { eventId: 'b' }];
  expect(outcomeDigest(outcome(state, records), [])).toBe(
    outcomeDigest(outcome(state, records.toReversed()), []),
  );
  expect(outcomeDigest(outcome(state, records.slice(1)), [])).not.toBe(
    outcomeDigest(outcome(state, records), []),
  );
});

test('the digest covers the request fingerprints', () => {
  const state = ipc([1]);
  expect(outcomeDigest(outcome(state), ['a', 'b'])).not.toBe(outcomeDigest(outcome(state), ['a']));
});
