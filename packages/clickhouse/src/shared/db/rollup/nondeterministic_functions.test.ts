import { describe, expect, it } from 'vitest';
import { BARE_FUNCTIONS } from '@noemata/clickhouse-sql/artifacts/catalog.ts';
import {
  isNondeterministicFunction,
  NONDETERMINISTIC_FUNCTIONS,
} from '@noemata/clickhouse-sql/catalog.ts';
import { nondeterministicCall } from './nondeterministic_functions.ts';

const call = nondeterministicCall;

describe('nondeterministicCall', () => {
  it('finds listed calls regardless of case, including in aggregates, lambdas, and parametric functions', () => {
    expect({
      now: call('now() - Timestamp'),
      upper: call('NOW() > Timestamp'),
      alias: call('current_timestamp() > Timestamp'),
      dictionary: call("dictGetString('services', 'owner', ServiceName)"),
      aggregate: call('sumState(rand() % 2)'),
      lambda: call('arrayMap(x -> x + rand(), Values)'),
      parametric: call('quantileDDState(0.01)(Duration + rowNumberInBlock())'),
      block: call('runningConcurrency(StartTime, EndTime)'),
      server: call("hostName() = 'a'"),
      session: call("currentUser() = 'default'"),
      rows: call('arrayJoin(Tags)'),
    }).toEqual({
      now: 'now()',
      upper: 'NOW()',
      alias: 'current_timestamp()',
      dictionary: 'dictGetString()',
      aggregate: 'rand()',
      lambda: 'rand()',
      parametric: 'rowNumberInBlock()',
      block: 'runningConcurrency()',
      server: 'hostName()',
      session: 'currentUser()',
      rows: 'arrayJoin()',
    });
  });

  it('finds a standalone name ClickHouse calls without parentheses', () => {
    expect({
      standard: call('CURRENT_TIMESTAMP > Timestamp'),
      today: call('toDate(Timestamp) = today'),
      quoted: call('`now` > Timestamp'),
      user: call("user = 'default'"),
    }).toEqual({
      standard: 'CURRENT_TIMESTAMP',
      today: 'today',
      quoted: 'now',
      user: 'user',
    });
  });

  it('ignores deterministic calls, unknown names, lambda parameters, and string literals', () => {
    expect({
      deterministic: call("lower(ServiceName) = 'api' AND toStartOfHour(Timestamp) > '2026-01-01'"),
      unknown: call('myFunction(Duration)'),
      qualified: call('t.now > 1'),
      column: call('rand + 1'),
      parameter: call('arrayMap(now -> now + 1, Values)'),
      string: call("SpanName = 'now()'"),
    }).toEqual({
      deterministic: undefined,
      unknown: undefined,
      qualified: undefined,
      column: undefined,
      parameter: undefined,
      string: undefined,
    });
  });
});

describe('NONDETERMINISTIC_FUNCTIONS', () => {
  it('keeps names unique and includes every function ClickHouse calls without parentheses', () => {
    expect(new Set(NONDETERMINISTIC_FUNCTIONS).size).toBe(NONDETERMINISTIC_FUNCTIONS.length);
    expect(BARE_FUNCTIONS.filter((name) => !isNondeterministicFunction(name))).toEqual([]);
  });
});
