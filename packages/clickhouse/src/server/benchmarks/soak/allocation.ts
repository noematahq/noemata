import type { HeapProfiler } from 'node:inspector';

/** Attributes each sample once to its nearest repository frame, including builtin children. */
export function summarizeAllocations(profile: HeapProfiler.SamplingHeapProfile) {
  const owners = new Map<string, number>();
  let allocatedBytes = 0;
  function visit(node: HeapProfiler.SamplingHeapProfileNode, parent: string) {
    const frame = node.callFrame;
    const path = /(?:packages|apps)\/.*$/.exec(frame.url)?.[0];
    const owner =
      path === undefined ? parent : `${path}:${frame.lineNumber + 1} ${frame.functionName}`;
    allocatedBytes += node.selfSize;
    owners.set(owner, (owners.get(owner) ?? 0) + node.selfSize);
    for (const child of node.children) {
      visit(child, owner);
    }
  }
  visit(profile.head, 'runtime / dependencies');
  return {
    allocatedBytes,
    owners: Object.fromEntries(
      [...owners].filter(([, bytes]) => bytes > 0).sort((a, b) => b[1] - a[1]),
    ),
  };
}
