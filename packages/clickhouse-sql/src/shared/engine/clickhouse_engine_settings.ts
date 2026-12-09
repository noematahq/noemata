import type { LevelScoping } from '@noemata/sql/level_frames.ts';
import type { InMemoryRuleSettings } from '@noemata/sql/plan/in_memory_type_rules.ts';

/** Query settings explicitly sent by the driver; omitted values are unknown server settings. */
export type InMemoryClickHouseSettings = Readonly<
  Record<string, string | number | boolean | undefined>
>;

/**
 * The query settings the in-memory engine reads for one statement, resolved
 * from the settings the driver sends and the statement's overrides. A
 * statement AST carries one such object; the driver keeps one per distinct
 * combination of settings (`ClickHouseDialect.withQuerySettings`).
 */
export interface ClickHouseEngineSettings {
  /**
   * The text that carries the settings to another thread: equal for two
   * objects exactly when their other fields are equal.
   */
  readonly key: string;
  /** Whether a join without a strictness is an `ALL` join (`join_default_strictness`). */
  readonly join_all: boolean;
  /**
   * How `IN` compares a NULL with the list, by `transform_null_in`; `null`
   * for a value the executor does not implement.
   */
  readonly nulls_in_list: 'equal' | 'propagate' | null;
  /** Whether `count(DISTINCT x)` counts exactly (`count_distinct_implementation` is `uniqExact`). */
  readonly count_distinct_exact: boolean;
  /** Scalar WITH visibility, by `enable_global_with_statement`; `disabled` when the server decides. */
  readonly scalar_with: 'disabled' | 'local' | 'nested';
  /** The settings the type rules read. */
  readonly rules: InMemoryRuleSettings;
}

/** A ClickHouse boolean setting: `null` when the driver does not send it or sends another value. */
function settingFlag(value: string | number | boolean | undefined): boolean | null {
  if (value === 1 || value === '1' || value === true) {
    return true;
  }
  return value === 0 || value === '0' || value === false ? false : null;
}

/** The engine's reading of the settings the driver sends. */
export function clickHouseEngineSettings(
  settings: InMemoryClickHouseSettings,
): ClickHouseEngineSettings {
  const timezone = settings.session_timezone;
  const nullIn = settingFlag(settings.transform_null_in ?? 0);
  const globalWith = settingFlag(settings.enable_global_with_statement);
  return keyed({
    join_all: settings.join_default_strictness === 'ALL',
    nulls_in_list: nullIn === null ? null : nullIn ? 'equal' : 'propagate',
    count_distinct_exact: settings.count_distinct_implementation === 'uniqExact',
    scalar_with: globalWith === null ? 'disabled' : globalWith ? 'nested' : 'local',
    rules: {
      cast_keeps_nullable: settingFlag(settings.cast_keep_nullable),
      empty_aggregate_null: settingFlag(settings.aggregate_functions_null_for_empty),
      unmatched_join_null: settingFlag(settings.join_use_nulls),
      session_timezone: typeof timezone === 'string' ? timezone : null,
    },
  });
}

/** The settings that `key`, the key of a settings object of another thread, carries. */
export function clickHouseEngineSettingsOf(key: string): ClickHouseEngineSettings {
  return keyed(JSON.parse(key) as Omit<ClickHouseEngineSettings, 'key'>);
}

/** The frozen settings object of `fields`, with the JSON text of `fields` as its key. */
function keyed(fields: Omit<ClickHouseEngineSettings, 'key'>): ClickHouseEngineSettings {
  return Object.freeze({
    key: JSON.stringify(fields),
    ...fields,
    rules: Object.freeze(fields.rules),
  });
}

/**
 * ClickHouse reads a select alias in every clause of its level, before a
 * `WITH` scalar of the same name, and reads an enclosing level's `WITH`
 * scalars but not its aliases. A qualifier names `db.t` as `t` as well.
 * A `WITH` scalar hides an enclosing CTE of the same name. A select alias
 * answers a name before a source column; `ClickHouseDialect.withQuerySettings`
 * refuses a `prefer_column_name_to_alias` that reads the column first.
 */
export const CLICKHOUSE_SCOPING: LevelScoping = {
  expression: ['alias', 'with'],
  enclosingExpression: ['with'],
  qualifiesByLastPart: true,
  scalarHidesCTE: true,
};

/** The expression lowering of each `transform_null_in` reading (see `StatementReader.lowering`). */
export const CLICKHOUSE_EXPRESSION_LOWERINGS: Readonly<
  Record<'equal' | 'propagate' | 'refused', object>
> = {
  equal: {},
  propagate: {},
  refused: {},
};
