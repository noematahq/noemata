import { describe, expect, it } from 'vitest';
import { summarizeHeapProfile } from './heap_summary.ts';
import type { V8SamplingHeapProfile, V8SamplingHeapProfileNode } from './v8_profile_types.ts';

function node(
  functionName: string,
  selfSize: number,
  children: V8SamplingHeapProfileNode[] = [],
  url = 'file:///a.ts',
  lineNumber = 0,
): V8SamplingHeapProfileNode {
  return {
    callFrame: { functionName, scriptId: '1', url, lineNumber, columnNumber: 0 },
    selfSize,
    children,
  };
}

function serialize(summary: ReturnType<typeof summarizeHeapProfile>) {
  return {
    totalBytes: summary.totalBytes,
    byFunction: summary.byFunction.map((r) => ({
      function: r.function,
      file: r.file,
      line: r.line,
      selfBytes: r.selfBytes,
      totalBytes: r.totalBytes,
      selfPct: Number(r.selfPct.toFixed(1)),
      totalPct: Number(r.totalPct.toFixed(1)),
    })),
    byFile: summary.byFile.map((r) => ({
      file: r.file,
      selfBytes: r.selfBytes,
      selfPct: Number(r.selfPct.toFixed(1)),
    })),
  };
}

describe('summarizeHeapProfile', () => {
  it('aggregates self and total bytes through children, skipping pseudo roots', () => {
    const profile: V8SamplingHeapProfile = {
      head: node('(root)', 0, [
        node('alloc', 100, [node('inner', 300, [], 'file:///b.ts', 19)], 'file:///a.ts', 9),
      ]),
    };

    expect(serialize(summarizeHeapProfile(profile))).toEqual({
      totalBytes: 400,
      byFunction: [
        {
          function: 'inner',
          file: 'file:///b.ts',
          line: 19,
          selfBytes: 300,
          totalBytes: 300,
          selfPct: 75,
          totalPct: 75,
        },
        {
          function: 'alloc',
          file: 'file:///a.ts',
          line: 9,
          selfBytes: 100,
          totalBytes: 400,
          selfPct: 25,
          totalPct: 100,
        },
      ],
      byFile: [
        { file: 'file:///b.ts', selfBytes: 300, selfPct: 75 },
        { file: 'file:///a.ts', selfBytes: 100, selfPct: 25 },
      ],
    });
  });

  it('returns an empty summary when no allocations were sampled', () => {
    const profile: V8SamplingHeapProfile = {
      head: node('(root)', 0, []),
    };

    const summary = summarizeHeapProfile(profile);
    expect(summary.totalBytes).toBe(0);
    expect(summary.byFunction).toEqual([]);
    expect(summary.byFile).toEqual([]);
  });

  it('respects top N', () => {
    const profile: V8SamplingHeapProfile = {
      head: node('(root)', 0, [node('a', 30), node('b', 20), node('c', 10)]),
    };

    expect(summarizeHeapProfile(profile, { top: 2 }).byFunction.map((r) => r.function)).toEqual([
      'a',
      'b',
    ]);
  });

  it('keeps wrapper frames whose self bytes are zero but whose descendants allocate', () => {
    const profile: V8SamplingHeapProfile = {
      head: node('(root)', 0, [
        node('parseRequest', 0, [node('inner', 200, [], 'file:///b.ts', 19)], 'file:///a.ts', 9),
      ]),
    };

    const summary = summarizeHeapProfile(profile);
    const parseRequest = summary.byFunction.find((r) => r.function === 'parseRequest');
    expect(parseRequest).toBeDefined();
    expect(parseRequest?.selfBytes).toBe(0);
    expect(parseRequest?.totalBytes).toBe(200);
  });

  it('does not double-count when a frame appears in multiple stacks', () => {
    const inner = (size: number, line: number): V8SamplingHeapProfileNode =>
      node('inner', size, [], 'file:///b.ts', line);
    const profile: V8SamplingHeapProfile = {
      head: node('(root)', 0, [
        node('a', 0, [inner(50, 19)], 'file:///a.ts', 9),
        node('b', 0, [inner(50, 19)], 'file:///a.ts', 29),
      ]),
    };

    const summary = summarizeHeapProfile(profile);
    expect(summary.totalBytes).toBe(100);
    const inner_ = summary.byFunction.find((r) => r.function === 'inner');
    expect(inner_?.selfBytes).toBe(100);
    expect(inner_?.totalBytes).toBe(100);
  });
});
