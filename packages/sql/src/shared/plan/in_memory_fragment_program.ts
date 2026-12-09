import { sameValueType, sameValueTypeKind, type InMemoryValueType } from './in_memory_type.ts';
import type { InMemoryRuleSettings } from './in_memory_type_rules.ts';
import type { InMemoryFragmentCode } from './in_memory_fragment_code.ts';
import type { InMemoryLiteral, InMemoryTypedExpression } from './query_plan.ts';
import type { PlanBody } from './untyped_plan.ts';

/**
 * Where the typer applies a typed fragment: as the value of an operand, or
 * converted by the dialect's `result` or `condition` rule for a position.
 */
export type InMemoryFragmentRole = 'value' | 'projection' | 'group' | 'predicate' | 'branch';

const ROLES: readonly InMemoryFragmentRole[] = [
  'value',
  'projection',
  'group',
  'predicate',
  'branch',
];

/**
 * A fragment typed for one role, which every use with the entry's argument
 * types shares:
 *
 * - `code`: the typed code, applied to the use's arguments.
 * - `argument`: the use's argument at this index, under `type`.
 * - `constant`: a constant the rules folded the body to.
 * - `refused`: the role's rule refused the typed body.
 */
export type InMemoryFragmentTyped =
  | { readonly code: InMemoryFragmentCode; readonly type: InMemoryValueType }
  | { readonly argument: number; readonly type: InMemoryValueType }
  | { readonly constant: InMemoryTypedExpression }
  | { readonly refused: null };

/**
 * One entry of a fragment's typed-code cache: the rule settings and argument
 * types it was typed for, the arguments a type rule read as options with
 * their values, the arguments a type rule required to be constants, the
 * refusal keywords the typing recorded, and the body typed
 * for each role, filled on first use. The entry keeps no typed body: the
 * typing that creates the entry fills the role of its use, and the first
 * use of another role types the body again from that use's arguments, which
 * have the entry's types, option values and constant arguments.
 */
export interface InMemoryFragmentTyping {
  readonly settings: InMemoryRuleSettings;
  readonly types: readonly InMemoryValueType[];
  readonly options: readonly number[];
  readonly values: readonly InMemoryLiteral[];
  /** The arguments that must be constants at a use, whatever their values. */
  readonly constants: readonly number[];
  /**
   * The arguments whose type the typing read only as a kind and a
   * nullability. A use matches the entry when such an argument's type has
   * the entry's kind and nullability (`sameValueTypeKind`), whatever its
   * width.
   */
  readonly kinds: readonly number[];
  readonly refusals: readonly string[];
  /** The body typed for each role, by the role's index in {@link ROLES}. */
  readonly roles: (InMemoryFragmentTyped | undefined)[];
}

/**
 * The program of one fragment body: the body, and its typed-code cache,
 * which holds the typed and compiled code of the body. Every statement that
 * uses a kept fragment shares the program.
 *
 * - Owner: the program. The planning thread's `FragmentPrograms` keeps the
 *   program of a kept fragment and drops it when the fragment's region is
 *   disposed or its chunk is freed. A program planned for one planning ends
 *   with the planning.
 * - Key: rule settings, argument types, option values read by type rules,
 *   whether required constant arguments are constant, and the kinds and
 *   nullability of arguments whose types rules read only that far. Integer
 *   widths therefore share an entry for `IN` items and JSON path keys.
 * - Bound: one entry for each distinct key that a typing of the body met.
 *   A rule reads the value of an argument at typing only when the value
 *   decides a type or whether the rule applies: a time zone, a `DateTime64`
 *   precision, the type name of `JSONExtract`. The executor reads every
 *   other value at execution (`InMemoryExecutionValue`), so the items of an
 *   `IN` list, JSON path keys and slice offsets are in no key. The entries
 *   are an array searched linearly.
 */
export class InMemoryFragmentProgram {
  readonly body: PlanBody;
  /**
   * Whether the program is the program of a kept fragment, which the
   * planning thread's `FragmentPrograms` keeps; a program planned for one
   * planning ends with the planning.
   */
  readonly kept: boolean;
  /**
   * The typed-code cache, `null` until the first entry: a program whose uses
   * type the body in place never adds one.
   */
  #entries: InMemoryFragmentTyping[] | null = null;

  constructor(body: PlanBody, kept: boolean) {
    this.body = body;
    this.kept = kept;
  }

  /**
   * The entry for `settings` and `types` whose option arguments have the
   * values `value` returns and whose constant arguments are constants;
   * `value` returns `undefined` for an argument that is not a constant.
   */
  find(
    settings: InMemoryRuleSettings,
    types: readonly InMemoryValueType[],
    value: (argument: number) => InMemoryLiteral | undefined,
  ): InMemoryFragmentTyping | undefined {
    const entries = this.#entries;
    if (entries === null) {
      return undefined;
    }
    for (let entry = 0; entry < entries.length; entry++) {
      const candidate = entries[entry]!;
      if (matches(candidate, settings, types, value)) {
        return candidate;
      }
    }
    return undefined;
  }

  add(entry: InMemoryFragmentTyping): void {
    const entries = this.#entries;
    if (entries === null) {
      this.#entries = [entry];
      return;
    }
    entries.push(entry);
  }
}

/** The index of `role` in an entry's {@link InMemoryFragmentTyping.roles}. */
export function fragmentRoleIndex(role: InMemoryFragmentRole): number {
  return ROLES.indexOf(role);
}

function matches(
  entry: InMemoryFragmentTyping,
  settings: InMemoryRuleSettings,
  types: readonly InMemoryValueType[],
  value: (argument: number) => InMemoryLiteral | undefined,
): boolean {
  if (!sameSettings(entry.settings, settings)) {
    return false;
  }
  const kept = entry.types;
  const { kinds } = entry;
  for (let index = 0; index < kept.length; index++) {
    if (
      !(kinds.includes(index)
        ? sameValueTypeKind(kept[index]!, types[index]!)
        : sameValueType(kept[index]!, types[index]!))
    ) {
      return false;
    }
  }
  const { options, values } = entry;
  for (let index = 0; index < options.length; index++) {
    const current = value(options[index]!);
    if (current === undefined || !Object.is(current, values[index])) {
      return false;
    }
  }
  const { constants } = entry;
  for (let index = 0; index < constants.length; index++) {
    if (value(constants[index]!) === undefined) {
      return false;
    }
  }
  return true;
}

/** Whether two rule settings are equal; a worker decodes a settings object per task. */
function sameSettings(left: InMemoryRuleSettings, right: InMemoryRuleSettings): boolean {
  return (
    left === right ||
    (left.cast_keeps_nullable === right.cast_keeps_nullable &&
      left.empty_aggregate_null === right.empty_aggregate_null &&
      left.unmatched_join_null === right.unmatched_join_null &&
      left.session_timezone === right.session_timezone)
  );
}
