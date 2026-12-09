import { describe, expect, it } from 'vitest';
import { memoryTableDDL } from './memory_table_ddl.ts';

describe('memoryTableDDL', () => {
  it('keeps the columns and drops the indexes and the clauses after the engine', () => {
    expect(
      memoryTableDDL(`CREATE TABLE IF NOT EXISTS db.t (
    Timestamp DateTime64(9) CODEC(Delta, ZSTD(1)),
    Lower String MATERIALIZED lower(Body),
    INDEX idx_a Timestamp TYPE minmax GRANULARITY 1,
    INDEX idx_b lower(Body) TYPE tokenbf_v1(32768, 3, 0) GRANULARITY 8
) ENGINE = MergeTree()
PARTITION BY toDate(Timestamp)
ORDER BY (Timestamp)
SETTINGS index_granularity = 8192
`),
    ).toBe(`CREATE TABLE IF NOT EXISTS db.t (
    Timestamp DateTime64(9) CODEC(Delta, ZSTD(1)),
    Lower String MATERIALIZED lower(Body)
) ENGINE = Memory`);
  });

  it('rewrites a statement in the layout that publication renders', () => {
    expect(
      memoryTableDDL(
        [
          'CREATE TABLE `db`.`t`',
          '(',
          '    `Timestamp` DateTime64(9) CODEC(Delta(8), ZSTD(1)),',
          "    `Body` String COMMENT 'The log body',",
          "    INDEX idx_body Body TYPE text(tokenizer = 'splitByNonAlpha')",
          ')',
          'ENGINE = MergeTree',
          'PARTITION BY toDate(Timestamp)',
          'ORDER BY Timestamp',
          'SETTINGS index_granularity = 8192',
          "COMMENT 'Managed by the Noemata deployment noemata'",
        ].join('\n'),
      ),
    ).toBe(
      [
        'CREATE TABLE `db`.`t`',
        '(',
        '    `Timestamp` DateTime64(9) CODEC(Delta(8), ZSTD(1)),',
        "    `Body` String COMMENT 'The log body'",
        ') ENGINE = Memory',
      ].join('\n'),
    );
  });

  it('rejects a statement with another engine', () => {
    expect(() =>
      memoryTableDDL('CREATE TABLE t (a UInt8) ENGINE = ReplacingMergeTree ORDER BY a'),
    ).toThrow('ENGINE = MergeTree');
  });
});
