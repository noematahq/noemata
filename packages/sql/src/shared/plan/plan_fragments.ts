import { InMemoryFragmentProgram } from './in_memory_fragment_program.ts';
import type { PlanCodeBuilder } from './plan_code.ts';
import type { PlanBody, PlanExpr, PlanLowered } from './untyped_plan.ts';

/** The part of a planning's state that the fragment uses of a plan are built in. */
export interface FragmentUses {
  /** The records of the plan's expressions. */
  readonly code: PlanCodeBuilder;
  /** The program of each fragment the plan's uses apply, by fragment index. */
  readonly fragments: InMemoryFragmentProgram[];
}

/**
 * The use of the kept fragment `program`, applied to the arguments pushed on
 * the code's argument stack after `mark`: a kept fragment is one fragment of
 * a plan however many positions use it.
 */
export function keptFragmentUse(
  program: InMemoryFragmentProgram,
  mark: number,
  ctx: FragmentUses,
): PlanExpr {
  const { fragments } = ctx;
  let index = fragments.indexOf(program);
  if (index === -1) {
    index = fragments.push(program) - 1;
  }
  return ctx.code.fragment(index, mark);
}

/**
 * `lowered`, planned for one planning from a record that keeps no program,
 * as a use of a fragment in `ctx.fragments`, which receives a program of a new
 * body: an operation's body reads each name, constant, value hole, window or
 * output reference, aggregate call and fragment use as an argument. A body
 * equal to the body of a fragment planned in this planning reuses that
 * fragment. A statement expression is returned as it is.
 */
export function perExecutionFragmentUse(
  lowered: PlanLowered,
  ctx: FragmentUses,
): PlanExpr | undefined {
  if (typeof lowered === 'number') {
    return lowered;
  }
  if (!('apply' in lowered)) {
    // An argument node only appears in a kept fragment's body.
    return undefined;
  }
  const { code, fragments } = ctx;
  const mark = code.mark();
  const body = fragmentBody(lowered, ctx, mark);
  if (body === undefined) {
    code.release(mark);
    return undefined;
  }
  let index = indexOfPlannedBody(fragments, body);
  if (index === -1) {
    index = fragments.push(new InMemoryFragmentProgram(body, false)) - 1;
  }
  return code.fragment(index, mark);
}

/**
 * The body of `lowered`, whose statement expressions become the arguments
 * pushed after `mark`, each once.
 */
function fragmentBody(
  lowered: PlanLowered,
  ctx: Pick<FragmentUses, 'code'>,
  mark: number,
): PlanBody | undefined {
  if (typeof lowered === 'number') {
    const { code } = ctx;
    const top = code.mark();
    for (let index = mark; index < top; index++) {
      if (code.same(code.pushed(index), lowered)) {
        return { argument: { index: index - mark } };
      }
    }
    code.push(lowered);
    return { argument: { index: top - mark } };
  }
  if (!('apply' in lowered)) {
    return undefined;
  }
  const { op, arguments: operands } = lowered.apply;
  const children = new Array<PlanBody>(operands.length);
  for (let index = 0; index < operands.length; index++) {
    const child = fragmentBody(operands[index]!, ctx, mark);
    if (child === undefined) {
      return undefined;
    }
    children[index] = child;
  }
  return { apply: { op, arguments: children } };
}

/** Whether two fragment bodies are equal node by node. */
function sameBody(left: PlanBody, right: PlanBody): boolean {
  if ('argument' in left) {
    return 'argument' in right && left.argument.index === right.argument.index;
  }
  if (!('apply' in right) || !sameOp(left.apply.op, right.apply.op)) {
    return false;
  }
  const leftOperands = left.apply.arguments;
  const rightOperands = right.apply.arguments;
  if (leftOperands.length !== rightOperands.length) {
    return false;
  }
  for (let index = 0; index < leftOperands.length; index++) {
    if (!sameBody(leftOperands[index]!, rightOperands[index]!)) {
      return false;
    }
  }
  return true;
}

/** Whether two operations of plain data are equal field by field. */
function sameOp(left: unknown, right: unknown): boolean {
  // `Object.is` keeps `-0` and `0` apart, which an option can spell.
  if (Object.is(left, right)) {
    return true;
  }
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index++) {
      if (!sameOp(left[index], right[index])) {
        return false;
      }
    }
    return true;
  }
  if (Array.isArray(right)) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  // Operations are plain records, so `for...in` lists their own fields without a key array.
  let fields = 0;
  for (const key in leftRecord) {
    if (!Object.hasOwn(rightRecord, key) || !sameOp(leftRecord[key], rightRecord[key])) {
      return false;
    }
    fields++;
  }
  for (const key in rightRecord) {
    if (Object.hasOwn(rightRecord, key)) {
      fields--;
    }
  }
  return fields === 0;
}

/** The index of the fragment planned for this planning whose body equals `body`, or -1. */
function indexOfPlannedBody(fragments: readonly InMemoryFragmentProgram[], body: PlanBody): number {
  for (let index = 0; index < fragments.length; index++) {
    const fragment = fragments[index]!;
    if (!fragment.kept && sameBody(fragment.body, body)) {
      return index;
    }
  }
  return -1;
}
