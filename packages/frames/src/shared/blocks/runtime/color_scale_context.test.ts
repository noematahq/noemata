import { firstValueFrom } from 'rxjs';
import { describe, expect, test } from 'vitest';
import {
  assignmentForDomain,
  createColorScaleAPI,
  projectSharedColorRange,
  sharedColorScaleKey,
  type ColorScaleAPI,
} from './color_scale_context.ts';

/** The categorical slots 1..N, so expectations read as ranks not raw hex. */
function color(slot: number): string {
  return `var(--chakra-colors-chart-categorical-${slot})`;
}

/** A key's `value → colour` assignment as a plain object, in domain order. */
async function assignment(api: ColorScaleAPI, key: string): Promise<Record<string, string>> {
  return Object.fromEntries(await firstValueFrom(api.assignment$(key)));
}

describe('createColorScaleAPI', () => {
  test('assigns colours by rank in the sorted values', async () => {
    const api = createColorScaleAPI();
    api.add('m', ['opus', 'fable', 'sonnet']);

    expect(await assignment(api, 'm')).toEqual({
      fable: color(1),
      opus: color(2),
      sonnet: color(3),
    });
  });

  test('pools contributors into a sorted union — the same value gets the same colour across charts', async () => {
    const api = createColorScaleAPI();
    // Two charts sharing a key see overlapping but unequal sets.
    api.add('m', ['opus', 'fable']);
    api.add('m', ['opus', 'sonnet', 'haiku']);

    // Union sorted: fable, haiku, opus, sonnet → ranks 1..4. Crucially `opus`
    // keeps its union rank (2) rather than a per-chart local rank.
    expect(await assignment(api, 'm')).toEqual({
      fable: color(1),
      haiku: color(2),
      opus: color(3),
      sonnet: color(4),
    });
  });

  test('recomputes as contributors update and are removed', async () => {
    const api = createColorScaleAPI();
    const a = api.add('m', ['opus']);
    const b = api.add('m', ['fable']);

    expect(await assignment(api, 'm')).toEqual({ fable: color(1), opus: color(2) });

    api.update(a, ['zeta']);
    expect(await assignment(api, 'm')).toEqual({ fable: color(1), zeta: color(2) });

    api.remove(b);
    expect(await assignment(api, 'm')).toEqual({ zeta: color(1) });
  });

  test('keys are independent', async () => {
    const api = createColorScaleAPI();
    api.add('cost', ['a', 'b']);
    api.add('signal', ['logs', 'metrics']);

    expect(await assignment(api, 'cost')).toEqual({ a: color(1), b: color(2) });
    expect(await assignment(api, 'signal')).toEqual({ logs: color(1), metrics: color(2) });
  });

  test('update / remove on a stale handle no-op', async () => {
    const api = createColorScaleAPI();
    const a = api.add('m', ['opus']);
    api.remove(a);
    api.update(a, ['fable']); // handle gone — must not resurrect
    api.remove(a); // idempotent

    expect(await assignment(api, 'm')).toEqual({});
  });

  test('subscribing to an unseen key yields an empty assignment', async () => {
    const api = createColorScaleAPI();
    expect(await assignment(api, 'never')).toEqual({});
  });
});

describe('sharedColorScaleKey', () => {
  test('returns the key when the scale only sets `share`', () => {
    expect(sharedColorScaleKey({ share: 'model' })).toBe('model');
  });

  test('returns undefined when the scale has no `share`', () => {
    expect(sharedColorScaleKey(undefined)).toBeUndefined();
    expect(sharedColorScaleKey({ scheme: 'set2' })).toBeUndefined();
  });

  test.each(['domain', 'range', 'scheme'] as const)(
    'an explicit %s pins the colours, so it wins over sharing',
    (option) => {
      const pinned = { domain: ['a'], range: ['red'], scheme: 'set2' }[option];
      expect(sharedColorScaleKey({ share: 'model', [option]: pinned })).toBeUndefined();
    },
  );
});

describe('assignmentForDomain', () => {
  test('wraps past the ramp length', () => {
    const domain = Array.from({ length: 12 }, (_, i) => `v${String(i).padStart(2, '0')}`);
    const result = assignmentForDomain(domain);
    // 10-colour ramp: slot 11 wraps to 1, slot 12 to 2.
    expect(result.get('v10')).toBe(color(1));
    expect(result.get('v11')).toBe(color(2));
  });
});

describe('projectSharedColorRange', () => {
  test('projects a chart’s own subset onto the shared assignment', () => {
    const shared = assignmentForDomain(['fable', 'haiku', 'opus', 'sonnet']);
    // A chart that only has fable + opus still gets their union-rank colours.
    expect(projectSharedColorRange(['opus', 'fable'], shared)).toEqual({
      domain: ['fable', 'opus'],
      range: [color(1), color(3)],
    });
  });

  test('falls back to local rank for a value the assignment does not cover yet', () => {
    // Empty assignment (the one-frame window before registration settles).
    expect(projectSharedColorRange(['b', 'a'], new Map())).toEqual({
      domain: ['a', 'b'],
      range: [color(1), color(2)],
    });
  });

  test('dedupes repeated values', () => {
    const shared = assignmentForDomain(['a', 'b']);
    expect(projectSharedColorRange(['a', 'a', 'b'], shared)).toEqual({
      domain: ['a', 'b'],
      range: [color(1), color(2)],
    });
  });
});
