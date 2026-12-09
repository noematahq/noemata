import { frameKeyOf, isPseudoFrame, parseFrameKey } from './frame_key.ts';
import type { V8SamplingHeapProfile, V8SamplingHeapProfileNode } from './v8_profile_types.ts';

interface HeapFrameSummary {
  function: string;
  file: string;
  line: number;
  selfBytes: number;
  totalBytes: number;
  selfPct: number;
  totalPct: number;
}

interface HeapFileSummary {
  file: string;
  selfBytes: number;
  selfPct: number;
}

export interface HeapSummary {
  totalBytes: number;
  byFunction: HeapFrameSummary[];
  byFile: HeapFileSummary[];
}

export interface HeapSummaryOptions {
  /** Limit `byFunction` / `byFile` to the top N entries. Default 20. */
  top?: number;
}

/**
 * Returns allocation bytes by call frame. `selfBytes` counts bytes allocated
 * directly by the frame; `totalBytes` includes its descendants. Pseudo frames are excluded.
 */
export function summarizeHeapProfile(
  profile: V8SamplingHeapProfile,
  options: HeapSummaryOptions = {},
): HeapSummary {
  const { top = 20 } = options;

  const selfByFrame = new Map<string, number>();
  const totalByFrame = new Map<string, number>();
  const selfByFile = new Map<string, number>();

  let totalBytes = 0;

  // Reuse one ancestor stack during the recursive walk.
  const ancestorStack: string[] = [];

  function walk(node: V8SamplingHeapProfileNode): void {
    const pseudo = isPseudoFrame(node.callFrame);
    const key = pseudo ? null : frameKeyOf(node.callFrame);

    if (!pseudo && node.selfSize > 0 && key !== null) {
      selfByFrame.set(key, (selfByFrame.get(key) ?? 0) + node.selfSize);
      const fileKey = node.callFrame.url || '<unknown>';
      selfByFile.set(fileKey, (selfByFile.get(fileKey) ?? 0) + node.selfSize);
      totalBytes += node.selfSize;

      const seen = new Set<string>();
      for (const ancestorKey of ancestorStack) {
        if (!seen.has(ancestorKey)) {
          seen.add(ancestorKey);
          totalByFrame.set(ancestorKey, (totalByFrame.get(ancestorKey) ?? 0) + node.selfSize);
        }
      }
      if (!seen.has(key)) {
        totalByFrame.set(key, (totalByFrame.get(key) ?? 0) + node.selfSize);
      }
    }

    if (key !== null) {
      ancestorStack.push(key);
    }
    for (const child of node.children) {
      walk(child);
    }
    if (key !== null) {
      ancestorStack.pop();
    }
  }

  walk(profile.head);

  const denominator = totalBytes > 0 ? totalBytes : 1;

  // Include frames with inclusive bytes even when they allocate no bytes directly.
  const allFrameKeys = new Set<string>([...selfByFrame.keys(), ...totalByFrame.keys()]);

  const byFunction: HeapFrameSummary[] = [...allFrameKeys]
    .map((key) => {
      const selfBytes = selfByFrame.get(key) ?? 0;
      const total = totalByFrame.get(key) ?? 0;
      const parsed = parseFrameKey(key);
      return {
        function: parsed.function,
        file: parsed.file,
        line: parsed.line,
        selfBytes,
        totalBytes: total,
        selfPct: (selfBytes / denominator) * 100,
        totalPct: (total / denominator) * 100,
      };
    })
    .sort((a, b) => b.selfBytes - a.selfBytes || b.totalBytes - a.totalBytes)
    .slice(0, top);

  const byFile: HeapFileSummary[] = [...selfByFile.entries()]
    .map(([file, selfBytes]) => ({
      file,
      selfBytes,
      selfPct: (selfBytes / denominator) * 100,
    }))
    .sort((a, b) => b.selfBytes - a.selfBytes)
    .slice(0, top);

  return { totalBytes, byFunction, byFile };
}
