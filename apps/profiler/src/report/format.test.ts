import { describe, expect, it } from 'vitest';
import type { CpuSummary } from './cpu_summary.ts';
import { renderCpuSummary, renderHeapSummary } from './format.ts';
import type { HeapSummary } from './heap_summary.ts';

function cpuSummary(overrides: Partial<CpuSummary> = {}): CpuSummary {
  return {
    durationMs: 1000,
    sampleCount: 100,
    workMs: 800,
    pseudo: { idleMs: 200, programMs: 0, gcMs: 0, otherMs: 0 },
    byFunction: [],
    byFile: [],
    ...overrides,
  };
}

function heapSummary(overrides: Partial<HeapSummary> = {}): HeapSummary {
  return { totalBytes: 0, byFunction: [], byFile: [], ...overrides };
}

describe('renderCpuSummary', () => {
  it('escapes pipe characters in markdown table cells', () => {
    const summary = cpuSummary({
      byFunction: [
        {
          function: 'a|b',
          file: 'file:///tmp/x|y.ts',
          line: 4,
          selfMs: 100,
          totalMs: 100,
          selfPct: 12.5,
          totalPct: 12.5,
          hits: 10,
        },
      ],
    });
    const rendered = renderCpuSummary(summary, 'markdown');
    expect(rendered).toContain('a\\|b');
    expect(rendered).toContain('/tmp/x\\|y.ts:5');
  });

  it('omits the line component for frames with line < 0 (native/builtin)', () => {
    const summary = cpuSummary({
      byFunction: [
        {
          function: 'builtinCallSite',
          file: '',
          line: -1,
          selfMs: 50,
          totalMs: 50,
          selfPct: 6.25,
          totalPct: 6.25,
          hits: 5,
        },
      ],
    });
    const rendered = renderCpuSummary(summary, 'text');
    expect(rendered).toContain('<unknown>');
    expect(rendered).not.toMatch(/<unknown>:0/);
  });
});

describe('renderHeapSummary', () => {
  it('handles negative, NaN, and Infinity byte values without producing junk units', () => {
    const summary = heapSummary({
      totalBytes: 1024,
      byFunction: [
        {
          function: 'odd',
          file: 'file:///a.ts',
          line: 0,
          selfBytes: -2048,
          totalBytes: Number.NaN,
          selfPct: 0,
          totalPct: 0,
        },
        {
          function: 'infinite',
          file: 'file:///a.ts',
          line: 0,
          selfBytes: Number.POSITIVE_INFINITY,
          totalBytes: 0,
          selfPct: 0,
          totalPct: 0,
        },
      ],
    });
    const rendered = renderHeapSummary(summary, 'text');
    expect(rendered).toMatch(/-2\.0 KB/);
    expect(rendered).toContain('NaN');
    expect(rendered).toContain('Infinity');
  });
});
