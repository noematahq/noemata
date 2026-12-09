import { describe, expect, it } from 'vitest';
import { SCENARIOS, resolveScenarios } from './registry.ts';
import { UnknownScenarioError } from './scenario_errors.ts';

const RANGE = { label: '1h', from_ms: 1785399411919, to_ms: 1785403011919 };
const CONTEXT = { origin: 'https://localhost:3000', range: RANGE };

describe('resolveScenarios', () => {
  it('runs every scenario when the config names none', () => {
    expect(resolveScenarios(undefined)).toEqual(SCENARIOS);
  });

  it('selects and orders by the configured ids', () => {
    expect(resolveScenarios(['otel_services']).map((s) => s.id)).toEqual(['otel_services']);
  });

  // A typo that silently shrank the run would look like a clean benchmark of
  // less than you asked for.
  it('rejects an unknown id rather than skipping it', () => {
    expect(() => resolveScenarios(['otel_overview', 'nope'])).toThrow(UnknownScenarioError);
    try {
      resolveScenarios(['nope']);
    } catch (error) {
      expect(UnknownScenarioError.is(error)).toBe(true);
      expect((error as Error).message).toContain('otel_overview');
    }
  });
});

describe('scenario resolvers', () => {
  it('carry the frozen window into the URL', () => {
    expect(SCENARIOS.map((scenario) => [scenario.id, scenario.noemata(CONTEXT).url])).toEqual([
      [
        'otel_overview',
        'https://localhost:3000/@frames/@opentelemetry?from=1785399411919&to=1785403011919',
      ],
      [
        'otel_services',
        'https://localhost:3000/@frames/@opentelemetry/services?from=1785399411919&to=1785403011919',
      ],
    ]);
  });

  it('are pure — the same context resolves identically', () => {
    for (const scenario of SCENARIOS) {
      expect(scenario.noemata(CONTEXT)).toEqual(scenario.noemata(CONTEXT));
    }
  });
});
