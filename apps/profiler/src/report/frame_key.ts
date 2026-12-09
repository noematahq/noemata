import type { V8CallFrame } from './v8_profile_types.ts';

export interface FrameKey {
  function: string;
  file: string;
  line: number;
}

/**
 * V8 emits four pseudo frames whose `functionName` starts with `(`:
 * `(root)`, `(idle)`, `(program)`, and `(garbage collector)`. They
 * represent scheduling state rather than user code and need to be
 * routed into their own bucket in summaries.
 */
export function isPseudoFrame(callFrame: V8CallFrame): boolean {
  return callFrame.functionName.startsWith('(');
}

/**
 * Stable string key for a call frame, suitable for use as a Map key.
 * JSON.stringify ensures the round-trip via `parseFrameKey` is safe
 * regardless of which characters appear in function names or URLs.
 */
export function frameKeyOf(callFrame: V8CallFrame): string {
  const key: FrameKey = {
    function: callFrame.functionName || '(anonymous)',
    file: callFrame.url || '<unknown>',
    line: callFrame.lineNumber,
  };
  return JSON.stringify(key);
}

export function parseFrameKey(serialized: string): FrameKey {
  return JSON.parse(serialized) as FrameKey;
}
