import type { InMemoryTypeRules } from '../in_memory_type_rules.ts';
import { typedCount, typedMax } from './typed_aggregates.ts';
import { typedCase } from './typed_case.ts';
import { typedCoalesce } from './typed_coalesce.ts';
import {
  isBooleanValue,
  typedComparison,
  typedIsNull,
  typedLogical,
  typedNot,
} from './typed_comparison.ts';
import { typedIn } from './typed_in.ts';
import { equalUnionType } from './typed_union.ts';
import { typedWindow } from './typed_window.ts';

/**
 * SQL-standard typing: comparisons, boolean operators, null tests, `IN`,
 * `COALESCE` and `CASE` over operands of matching categories, UTF-16 string
 * order, and NULL for every empty or unmatched value. A dialect without its
 * own rules plans only these.
 */
export const STANDARD_IN_MEMORY_RULES: InMemoryTypeRules = {
  strings: 'utf16',

  apply(op, operands) {
    if ('compare' in op || 'and' in op || 'or' in op) {
      const a = operands.at(0);
      const b = operands.at(1);
      if (a === undefined || b === undefined) {
        return undefined;
      }
      return 'compare' in op
        ? typedComparison(op.compare.operator, a, b, 'utf16')
        : typedLogical('and' in op ? 'and' : 'or', a, b);
    }
    if ('not' in op || 'is_null' in op) {
      const value = operands.at(0);
      if (value === undefined) {
        return undefined;
      }
      return 'not' in op ? typedNot(value) : typedIsNull(value, op.is_null.negated);
    }
    if ('coalesce' in op) {
      return typedCoalesce(STANDARD_IN_MEMORY_RULES, operands, false);
    }
    if ('case' in op) {
      return typedCase(STANDARD_IN_MEMORY_RULES, operands, op.case.simple, false);
    }
    if ('in' in op) {
      return typedIn(operands, op.in.nulls, op.in.negated);
    }
    return undefined;
  },

  aggregate(op, operands) {
    if ('count' in op || 'count_rows' in op) {
      return typedCount(operands, 'count' in op && op.count.distinct, true);
    }
    if ('max' in op) {
      return typedMax(operands.at(0), {
        strings: 'utf16',
        nan: 'greatest',
        empty: () => ({ value: null, nullable: true }),
      });
    }
    return undefined;
  },

  window: typedWindow,

  arrayJoin(array) {
    return 'list' in array.type.value
      ? { array, element: array.type.value.list.element }
      : undefined;
  },

  condition(value) {
    return isBooleanValue(value) ? value : undefined;
  },

  result(value) {
    return value;
  },

  joinKey() {
    return true;
  },

  joinNullExtension(type) {
    return { type: { ...type, nullable: true }, value: null };
  },

  joinOpaqueExtension() {
    return { value: null };
  },

  unionColumn: equalUnionType,

  scalarBinding() {
    return true;
  },

  readsAsColumn() {
    return true;
  },
};
