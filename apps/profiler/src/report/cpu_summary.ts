import { frameKeyOf, isPseudoFrame, parseFrameKey } from './frame_key.ts';
import type { V8CpuProfile, V8CpuProfileNode } from './v8_profile_types.ts';

interface CpuFrameSummary {
  function: string;
  file: string;
  line: number;
  selfMs: number;
  totalMs: number;
  selfPct: number;
  totalPct: number;
  hits: number;
}

interface CpuFileSummary {
  file: string;
  selfMs: number;
  selfPct: number;
}

interface CpuPseudoSummary {
  idleMs: number;
  programMs: number;
  gcMs: number;
  otherMs: number;
}

export interface CpuSummary {
  /** Wall-clock duration of the profile window, ms. */
  durationMs: number;
  sampleCount: number;
  /** Total non-pseudo CPU time in ms (sum of `selfMs` for real frames). */
  workMs: number;
  byFunction: CpuFrameSummary[];
  byFile: CpuFileSummary[];
  pseudo: CpuPseudoSummary;
}

export interface CpuSummaryOptions {
  /** Limit `byFunction` / `byFile` to the top N entries. Default 20. */
  top?: number;
  /** Include `(idle)` / `(program)` etc. as regular rows. Default false. */
  includePseudo?: boolean;
}

/**
 * Returns CPU time by call frame. `selfMs` counts time at the top of the stack;
 * `totalMs` includes time anywhere in the stack. Pseudo frames are summarized separately unless
 * `includePseudo` is true.
 */
export function summarizeCpuProfile(
  profile: V8CpuProfile,
  options: CpuSummaryOptions = {},
): CpuSummary {
  const { top = 20, includePseudo = false } = options;

  const nodeById = new Map<number, V8CpuProfileNode>();
  const parentOf = new Map<number, number>();
  const keyById = new Map<number, string>();
  const isPseudoById = new Map<number, boolean>();

  for (const node of profile.nodes) {
    nodeById.set(node.id, node);
    keyById.set(node.id, frameKeyOf(node.callFrame));
    isPseudoById.set(node.id, isPseudoFrame(node.callFrame));
  }
  for (const node of profile.nodes) {
    for (const childId of node.children ?? []) {
      parentOf.set(childId, node.id);
    }
  }

  const selfByFrame = new Map<string, { self: number; hits: number }>();
  const totalByFrame = new Map<string, number>();
  const selfByFile = new Map<string, number>();
  const pseudo: CpuPseudoSummary = { idleMs: 0, programMs: 0, gcMs: 0, otherMs: 0 };

  let workUs = 0;
  const inclusive = new Set<string>();

  for (let i = 0; i < profile.samples.length; i++) {
    const leafId = profile.samples[i];
    const delta = profile.timeDeltas[i] ?? 0;
    if (delta <= 0) {
      continue;
    }
    const leaf = nodeById.get(leafId);
    if (!leaf) {
      continue;
    }

    if (!includePseudo && isPseudoById.get(leafId)) {
      const name = leaf.callFrame.functionName;
      const ms = delta / 1000;
      if (name === '(idle)') {
        pseudo.idleMs += ms;
      } else if (name === '(program)') {
        pseudo.programMs += ms;
      } else if (name === '(garbage collector)') {
        pseudo.gcMs += ms;
      } else {
        pseudo.otherMs += ms;
      }
      continue;
    }

    workUs += delta;

    const leafKey = keyById.get(leafId)!;
    const leafEntry = selfByFrame.get(leafKey) ?? { self: 0, hits: 0 };
    leafEntry.self += delta;
    selfByFrame.set(leafKey, leafEntry);
    const fileKey = leaf.callFrame.url || '<unknown>';
    selfByFile.set(fileKey, (selfByFile.get(fileKey) ?? 0) + delta);

    inclusive.clear();
    let cursorId: number | undefined = leafId;
    while (cursorId !== undefined) {
      if (!isPseudoById.get(cursorId)) {
        inclusive.add(keyById.get(cursorId)!);
      }
      cursorId = parentOf.get(cursorId);
    }
    for (const key of inclusive) {
      totalByFrame.set(key, (totalByFrame.get(key) ?? 0) + delta);
    }
  }

  // Aggregate hit counts across nodes that share a call frame.
  for (const node of profile.nodes) {
    const hits = node.hitCount ?? 0;
    if (hits === 0) {
      continue;
    }
    if (!includePseudo && isPseudoById.get(node.id)) {
      continue;
    }
    const key = keyById.get(node.id)!;
    const entry = selfByFrame.get(key) ?? { self: 0, hits: 0 };
    entry.hits += hits;
    selfByFrame.set(key, entry);
  }

  const durationMs = (profile.endTime - profile.startTime) / 1000;
  const workMs = workUs / 1000;
  const denominator = workMs > 0 ? workMs : 1;

  // Include frames with inclusive time even when their self time is zero.
  const allFrameKeys = new Set<string>([...selfByFrame.keys(), ...totalByFrame.keys()]);

  const byFunction: CpuFrameSummary[] = [...allFrameKeys]
    .map((key) => {
      const selfEntry = selfByFrame.get(key) ?? { self: 0, hits: 0 };
      const total = totalByFrame.get(key) ?? 0;
      const parsed = parseFrameKey(key);
      return {
        function: parsed.function,
        file: parsed.file,
        line: parsed.line,
        selfMs: selfEntry.self / 1000,
        totalMs: total / 1000,
        selfPct: (selfEntry.self / 1000 / denominator) * 100,
        totalPct: (total / 1000 / denominator) * 100,
        hits: selfEntry.hits,
      };
    })
    .sort((a, b) => b.selfMs - a.selfMs || b.totalMs - a.totalMs)
    .slice(0, top);

  const byFile: CpuFileSummary[] = [...selfByFile.entries()]
    .map(([file, selfUs]) => ({
      file,
      selfMs: selfUs / 1000,
      selfPct: (selfUs / 1000 / denominator) * 100,
    }))
    .sort((a, b) => b.selfMs - a.selfMs)
    .slice(0, top);

  return {
    durationMs,
    sampleCount: profile.samples.length,
    workMs,
    byFunction,
    byFile,
    pseudo,
  };
}
