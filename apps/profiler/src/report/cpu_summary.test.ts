import { describe, expect, it } from 'vitest';
import { summarizeCpuProfile } from './cpu_summary.ts';
import type { V8CpuProfile } from './v8_profile_types.ts';

function frame(
  id: number,
  functionName: string,
  url = 'file:///a.ts',
  lineNumber = 0,
  children: number[] = [],
) {
  return {
    id,
    callFrame: { functionName, scriptId: '1', url, lineNumber, columnNumber: 0 },
    hitCount: 0,
    children,
  };
}

function buildProfile(overrides: Partial<V8CpuProfile> = {}): V8CpuProfile {
  return {
    startTime: 0,
    endTime: 10_000, // 10ms
    nodes: [
      frame(1, '(root)', '', 0, [2, 3, 4]),
      frame(2, 'doWork', 'file:///a.ts', 9, [5]),
      frame(3, '(idle)', '', 0),
      frame(4, '(garbage collector)', '', 0),
      frame(5, 'inner', 'file:///b.ts', 19),
    ],
    samples: [],
    timeDeltas: [],
    ...overrides,
  };
}

function serialize(summary: ReturnType<typeof summarizeCpuProfile>) {
  return {
    durationMs: summary.durationMs,
    sampleCount: summary.sampleCount,
    workMs: Number(summary.workMs.toFixed(3)),
    pseudo: {
      idleMs: Number(summary.pseudo.idleMs.toFixed(3)),
      programMs: Number(summary.pseudo.programMs.toFixed(3)),
      gcMs: Number(summary.pseudo.gcMs.toFixed(3)),
      otherMs: Number(summary.pseudo.otherMs.toFixed(3)),
    },
    byFunction: summary.byFunction.map((r) => ({
      function: r.function,
      file: r.file,
      line: r.line,
      selfMs: Number(r.selfMs.toFixed(3)),
      totalMs: Number(r.totalMs.toFixed(3)),
      selfPct: Number(r.selfPct.toFixed(1)),
      totalPct: Number(r.totalPct.toFixed(1)),
    })),
    byFile: summary.byFile.map((r) => ({
      file: r.file,
      selfMs: Number(r.selfMs.toFixed(3)),
      selfPct: Number(r.selfPct.toFixed(1)),
    })),
  };
}

describe('summarizeCpuProfile', () => {
  it('attributes self time to the sampled node and totals up through children', () => {
    // 4 samples × 1ms = 4ms total. doWork itself sampled twice (2ms),
    // inner (child of doWork) sampled twice (2ms). Total for doWork = 4ms.
    const profile = buildProfile({
      samples: [2, 5, 5, 2],
      timeDeltas: [1000, 1000, 1000, 1000],
    });

    const summary = summarizeCpuProfile(profile);

    expect(serialize(summary)).toEqual({
      durationMs: 10,
      sampleCount: 4,
      workMs: 4,
      pseudo: { idleMs: 0, programMs: 0, gcMs: 0, otherMs: 0 },
      byFunction: [
        {
          function: 'doWork',
          file: 'file:///a.ts',
          line: 9,
          selfMs: 2,
          totalMs: 4,
          selfPct: 50,
          totalPct: 100,
        },
        {
          function: 'inner',
          file: 'file:///b.ts',
          line: 19,
          selfMs: 2,
          totalMs: 2,
          selfPct: 50,
          totalPct: 50,
        },
      ],
      byFile: [
        { file: 'file:///a.ts', selfMs: 2, selfPct: 50 },
        { file: 'file:///b.ts', selfMs: 2, selfPct: 50 },
      ],
    });
  });

  it('routes pseudo frames into their own bucket by default', () => {
    const profile = buildProfile({
      samples: [3, 4, 2, 5],
      timeDeltas: [1000, 500, 250, 250],
    });

    const summary = summarizeCpuProfile(profile);

    expect(summary.pseudo).toEqual({ idleMs: 1, programMs: 0, gcMs: 0.5, otherMs: 0 });
    expect(summary.workMs).toBeCloseTo(0.5, 5);
    expect(summary.byFunction.map((r) => r.function)).toEqual(['doWork', 'inner']);
  });

  it('includes pseudo frames as regular rows when includePseudo is true', () => {
    const profile = buildProfile({
      samples: [3, 2],
      timeDeltas: [1000, 1000],
    });

    const summary = summarizeCpuProfile(profile, { includePseudo: true });

    expect(summary.byFunction.map((r) => r.function)).toContain('(idle)');
  });

  it('respects top N', () => {
    const profile = buildProfile({
      samples: [2, 5],
      timeDeltas: [2000, 1000],
    });

    const summary = summarizeCpuProfile(profile, { top: 1 });

    expect(summary.byFunction).toHaveLength(1);
    expect(summary.byFunction[0].function).toBe('doWork');
  });
});
