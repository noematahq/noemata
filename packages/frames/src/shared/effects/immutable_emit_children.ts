import type { EmitChildPlan } from './emit_plan.ts';

const immutable = new WeakSet<readonly EmitChildPlan[]>();

/** Freeze an owned instruction tree so delivery can retain its encoded representation. */
export function freezeEmitChildren(children: EmitChildPlan[]): readonly EmitChildPlan[] {
  freezeTree(children);
  immutable.add(children);
  return children;
}

/** Whether the planner or receiver has frozen this complete instruction tree. */
export function isImmutableEmitChildren(children: readonly EmitChildPlan[]): boolean {
  return immutable.has(children);
}

function freezeTree(value: unknown): void {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      freezeTree(child);
    }
    Object.freeze(value);
  }
}
