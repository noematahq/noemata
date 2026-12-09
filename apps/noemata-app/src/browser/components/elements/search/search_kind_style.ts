import type { ComponentType } from 'react';
import {
  LuAmpersands,
  LuColumns3,
  LuDatabase,
  LuEqual,
  LuFileCode,
  LuHash,
  LuKey,
  LuLayers,
  LuParentheses,
  LuSettings,
  LuSigma,
  LuTable,
  LuTag,
  LuType,
} from 'react-icons/lu';
import type { IconType } from 'react-icons';
import type { CompletionKind } from '@noemata/db/sql_completion/completion_types.ts';

/**
 * Visual identity for one suggestion kind: an icon and a Chakra color
 * token. The icon is the same react-icons set used elsewhere in the app
 * (`react-icons/lu`) so the suggestion popover feels native.
 *
 * The map is closed over the {@link CompletionKind} union, which means
 * adding a new kind upstream is a compile error here until it is paired
 * with an icon and color — a deliberate trip-wire against silently
 * falling back to a generic look.
 */
export interface KindStyle {
  icon: ComponentType<{ size?: string | number }> | IconType;
  /** Chakra color token, e.g. `purple.500`. */
  color: string;
  /** Short, human-readable label for screen readers. */
  ariaLabel: string;
}

export const KIND_STYLE: Record<CompletionKind, KindStyle> = {
  keyword: { icon: LuKey, color: 'purple.500', ariaLabel: 'Keyword' },
  function: { icon: LuParentheses, color: 'blue.500', ariaLabel: 'Function' },
  aggregate: { icon: LuSigma, color: 'blue.600', ariaLabel: 'Aggregate function' },
  table: { icon: LuTable, color: 'teal.500', ariaLabel: 'Table' },
  cte: { icon: LuLayers, color: 'teal.400', ariaLabel: 'CTE' },
  subquery_alias: { icon: LuLayers, color: 'teal.300', ariaLabel: 'Subquery alias' },
  table_function: { icon: LuFileCode, color: 'teal.600', ariaLabel: 'Table function' },
  column: { icon: LuColumns3, color: 'green.600', ariaLabel: 'Column' },
  value: { icon: LuTag, color: 'orange.500', ariaLabel: 'Value' },
  post_lhs_operator: { icon: LuEqual, color: 'cyan.600', ariaLabel: 'Operator' },
  post_rhs_operator: { icon: LuAmpersands, color: 'cyan.700', ariaLabel: 'Logical connective' },
  setting: { icon: LuSettings, color: 'gray.500', ariaLabel: 'Setting' },
  data_type: { icon: LuType, color: 'pink.500', ariaLabel: 'Data type' },
  engine: { icon: LuHash, color: 'pink.600', ariaLabel: 'Engine' },
  format: { icon: LuHash, color: 'pink.400', ariaLabel: 'Format' },
  database: { icon: LuDatabase, color: 'teal.700', ariaLabel: 'Database' },
};
