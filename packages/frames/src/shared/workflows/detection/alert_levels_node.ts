import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import { ONE, ZERO } from '@noemata/sql/query_literals.ts';
import { q, type QueryBuilder, type QuerySelectListItemNode } from '@noemata/sql/query_node.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import {
  ALERT_LEVELS,
  type AlertLevel,
} from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type { AlertStateDefinition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import { normalizeAlertTransition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import {
  ALERT_FLAG_COLUMNS,
  ALERT_PRESENT_ITEM,
  alertFlagAlias,
  alertFlagItem,
} from './alert_columns.ts';

/** One level of an {@link AlertLevelsNode}. */
export interface AlertLevelFlags {
  readonly level: AlertLevel;
  /** The select item of the level's enter flag column. */
  readonly enter: QuerySelectListItemNode;
  /**
   * The select item of the level's leave flag column: the authored leave
   * predicate, or the NULL-safe negation of the enter predicate. `NOT (NULL >
   * 0)` is `NULL`, which would leave both flags false and let a `NULL`
   * reading refresh a firing instance forever, so `coalesce(enter, 0)`
   * collapses a `NULL` enter to `false` before `NOT` flips it.
   */
  readonly leave: QuerySelectListItemNode;
}

/** Passes the enter and the leave flag of `flags` to `mark`. The level is a string. */
function markAlertLevelFlags(
  { enter, leave }: MarkedFields<AlertLevelFlags, { level: 'skip'; enter: 'mark'; leave: 'mark' }>,
  mark: InternedMark,
): void {
  mark.node(enter);
  mark.node(leave);
}

/**
 * The enter and leave flag items of each of the three alert levels, in
 * level order. The machine reads them as 0/1 flag columns. A level that is
 * not configured flags `0` to enter and `1` to leave.
 */
export class AlertLevelsNode extends QueryObjectNode<'alert_levels', readonly AlertLevelFlags[]> {
  constructor(levels: readonly AlertLevelFlags[]) {
    if (
      levels.length !== ALERT_LEVELS.length ||
      levels.some(({ level }, index) => level !== ALERT_LEVELS[index])
    ) {
      throw new TypeError('An alert levels node flags each alert level once, in level order.');
    }
    super('alert_levels', levels);
  }

  /** Passes the flags of each level to `mark`. */
  override markInterned(mark: InternedMark): void {
    for (const flags of this.body) {
      markAlertLevelFlags(flags, mark);
    }
  }

  get levels(): readonly AlertLevelFlags[] {
    return this.body;
  }

  /**
   * The machine's presence marker and each level's enter and leave flags as
   * select items, for a statement that projects the columns the predicates
   * read. A statement reads them when it is built.
   */
  get flagItems(): readonly QuerySelectListItemNode[] {
    return [ALERT_PRESENT_ITEM, ...this.body.flatMap(({ enter, leave }) => [enter, leave])];
  }

  /** The columns of {@link flagItems}, in order. */
  get flagColumns(): readonly string[] {
    return ALERT_FLAG_COLUMNS;
  }
}

/** The default leave flag item: the NULL-safe negation of the enter predicate, under `alias`. */
const DEFAULT_LEAVE_ITEM = queryTemplate(
  'select_item',
  { enter: 'expression', alias: 'unqualified_identifier' },
  ({ enter, alias }, tq) =>
    tq.aliasedSelectItem(
      tq.selectItem(tq.unary({ not: {} }, tq.call('coalesce', [enter, ZERO]))),
      alias,
    ),
);

/** The flags of each level that a definition does not configure: `0` to enter, `1` to leave. */
export const UNCONFIGURED_LEVEL_FLAGS: Readonly<Record<AlertLevel, AlertLevelFlags>> = {
  critical: {
    level: 'critical',
    enter: alertFlagItem(q.cached, 'enter', 'critical', ZERO),
    leave: alertFlagItem(q.cached, 'leave', 'critical', ONE),
  },
  warning: {
    level: 'warning',
    enter: alertFlagItem(q.cached, 'enter', 'warning', ZERO),
    leave: alertFlagItem(q.cached, 'leave', 'warning', ONE),
  },
  info: {
    level: 'info',
    enter: alertFlagItem(q.cached, 'enter', 'info', ZERO),
    leave: alertFlagItem(q.cached, 'leave', 'info', ONE),
  },
};

/**
 * The flag items of `definition`: the levels a detection document authors,
 * or the levels a burn rate's settings derive from its lattice. An authored
 * predicate's item is a document leaf; a default leave is one invocation of
 * {@link DEFAULT_LEAVE_ITEM}. The predicates are authored SQL, so the
 * statement of such a detection depends on the levels it configures.
 */
export function alertLevelsNode(
  build: QueryBuilder,
  definition: Pick<AlertStateDefinition<string>, 'levels'>,
): AlertLevelsNode {
  return new AlertLevelsNode(
    ALERT_LEVELS.map((level) => {
      const authored = definition.levels[level];
      if (authored === undefined) {
        return UNCONFIGURED_LEVEL_FLAGS[level];
      }
      const transition = normalizeAlertTransition(authored);
      const enter = build.valueExpression(transition.enter);
      return {
        level,
        enter: alertFlagItem(build, 'enter', level, enter),
        leave:
          transition.leave === null
            ? build.bind(DEFAULT_LEAVE_ITEM, { enter, alias: alertFlagAlias('leave', level) })
            : alertFlagItem(build, 'leave', level, build.valueExpression(transition.leave)),
      };
    }),
  );
}

/**
 * `levels`, for an instance node that flags the levels of a detection with an alert.
 * Throws a `TypeError` for a node lowered without one.
 */
export function expectAlertLevels(levels: AlertLevelsNode | null): AlertLevelsNode {
  if (levels === null) {
    throw new TypeError(
      'An alerting detection requires the alert level predicates of its detection node.',
    );
  }
  return levels;
}
