import { describe, expect, it } from 'vitest';
import { stubLoadedIntegration } from '../testing/stand_in_integration.ts';
import { resolveEnabledIntegrations, selectableIntegrations } from './enabled.ts';
import { loadIntegrations } from './load_integrations.ts';
import type { LoadedIntegration } from './loaded_integration.ts';

const ids = (integrations: LoadedIntegration[]): string[] =>
  integrations.map((integration) => integration.id);

describe('resolveEnabledIntegrations', () => {
  const base = stubLoadedIntegration('base', { required: true });
  const hidden = stubLoadedIntegration('hidden', { hidden: true });
  const hub = stubLoadedIntegration('hub', { requires: ['hidden', 'base'] });
  const leaf = stubLoadedIntegration('leaf', { requires: ['hub'] });

  it('enables the required integrations for a project that lists none', () => {
    expect(ids(resolveEnabledIntegrations([base, hidden, hub, leaf], []).enabled)).toEqual([
      'base',
    ]);
  });

  it('orders every integration after the ones it requires, transitively', () => {
    const { enabled } = resolveEnabledIntegrations([leaf, hub, hidden, base], ['leaf']);
    expect(ids(enabled)).toEqual(['base', 'hidden', 'hub', 'leaf']);
  });

  it('lists each integration once when reached from several roots', () => {
    const { enabled } = resolveEnabledIntegrations([base, hidden, hub, leaf], ['hub', 'hidden']);
    expect(ids(enabled)).toEqual(['base', 'hidden', 'hub']);
  });

  it('reports ids that match no integration', () => {
    const { enabled, problems } = resolveEnabledIntegrations([base], ['nope', 'base']);
    expect(ids(enabled)).toEqual(['base']);
    expect(problems).toEqual([{ id: 'nope', reason: 'no integration with that id is available' }]);
  });

  it('skips an integration whose requirement nothing provides, naming the id', () => {
    const a = stubLoadedIntegration('a', { requires: ['missing'] });
    const { enabled, problems } = resolveEnabledIntegrations([base, a], ['a']);
    expect(ids(enabled)).toEqual(['base']);
    expect(problems).toEqual([
      { id: 'a', reason: 'requires "missing", which is not an installed integration' },
    ]);
  });

  it('attributes a transitive missing requirement to the integration the project listed', () => {
    const hub = stubLoadedIntegration('hub', { requires: ['missing'] });
    const leaf = stubLoadedIntegration('leaf', { requires: ['hub'] });
    const { enabled, problems } = resolveEnabledIntegrations([hub, leaf], ['leaf']);
    expect(ids(enabled)).toEqual([]);
    expect(problems.map((problem) => problem.id)).toEqual(['leaf']);
  });

  it('skips a requirement cycle', () => {
    const a = stubLoadedIntegration('a', { requires: ['b'] });
    const b = stubLoadedIntegration('b', { requires: ['a'] });
    const { enabled, problems } = resolveEnabledIntegrations([a, b], ['a']);
    expect(ids(enabled)).toEqual([]);
    expect(problems).toEqual([{ id: 'a', reason: 'requires "a" through a cycle' }]);
  });

  it('resolves every vendored requirement and puts opentelemetry before its dependants', async () => {
    const integrations = await loadIntegrations();
    const { enabled, problems } = resolveEnabledIntegrations(
      integrations,
      integrations.map((integration) => integration.id),
    );
    expect(problems).toEqual([]);
    expect(ids(enabled).indexOf('opentelemetry')).toBeLessThan(ids(enabled).indexOf('claude_code'));
    expect(ids(enabled).indexOf('hostmetrics')).toBeLessThan(ids(enabled).indexOf('codex'));
  });
});

describe('selectableIntegrations', () => {
  it('drops required and hidden integrations', async () => {
    const integrations = await loadIntegrations();
    expect(ids(selectableIntegrations(integrations)).sort()).toEqual([
      'claude_code',
      'codex',
      'hostmetrics',
      'otel_collector',
      'vitest',
    ]);
  });
});
