import { describe, expect, it } from 'vitest';
import { buildRenderState } from './build_render_state.ts';

const readUrl = (env: ReturnType<typeof buildRenderState>, names: string[]) =>
  env.urlState.read(names);

describe('buildRenderState', () => {
  it("seeds no window at all when none was asked for, so the page's own applies", () => {
    // The load-bearing assertion: `from`/`to` must be absent, not defaulted.
    // The frame boundary seeds `settings.default_timerange` as URL-synced
    // state, so anything seeded here would silently win over what it declares.
    expect(readUrl(buildRenderState(), ['from', 'to'])).toEqual({
      from: undefined,
      to: undefined,
    });
  });

  it('seeds the requested window', () => {
    const env = buildRenderState({ window: { from: 'now-15m', to: 'now' } });
    expect(readUrl(env, ['from', 'to'])).toEqual({ from: 'now-15m', to: 'now' });
  });

  it('layers explicit url params over the window', () => {
    const env = buildRenderState({
      window: { from: 'now-15m', to: 'now' },
      url: { from: 'now-7d', tab: 'errors' },
    });
    expect(readUrl(env, ['from', 'to', 'tab'])).toEqual({
      from: 'now-7d',
      to: 'now',
      tab: 'errors',
    });
  });

  it('seeds url params with no window at all', () => {
    const env = buildRenderState({ url: { tab: 'errors' } });
    expect(readUrl(env, ['from', 'tab'])).toEqual({ from: undefined, tab: 'errors' });
  });

  it('seeds localStorage entries under their full keys', () => {
    const env = buildRenderState({ localStorage: { 'demo:columns': ['a', 'b'] } });
    expect(env.localState.get('demo:columns', () => 'unseeded')).toEqual(['a', 'b']);
  });

  it('is isolated per call, so concurrent runs never collide', () => {
    const first = buildRenderState({ url: { tab: 'a' } });
    const second = buildRenderState({ url: { tab: 'b' } });
    first.urlState.write({ tab: 'changed' });
    expect(readUrl(second, ['tab'])).toEqual({ tab: 'b' });
  });
});
