import { describe, expect, it } from 'vitest';
import { buildModelOptions, supportedEffort, type AgentEffortLevel } from './agent_models.ts';

describe('buildModelOptions', () => {
  it('prepends the default option with the default model label and effort levels', () => {
    expect(
      buildModelOptions({
        models: [{ name: 'sonnet', label: 'Sonnet 5.5' }],
        default_model: { label: 'Opus 5.5', effort_levels: ['low', 'high'] },
      }),
    ).toEqual([
      { name: '', label: 'Opus 5.5', effort_levels: ['low', 'high'] },
      { name: 'sonnet', label: 'Sonnet 5.5' },
    ]);
  });

  it('sorts the models by label', () => {
    expect(
      buildModelOptions({
        models: [
          { name: 'sonnet', label: 'Sonnet 5.5' },
          { name: 'fable', label: 'Fable 5.1' },
          { name: 'opus', label: 'Opus 5.5' },
        ],
      }).map((option) => option.label),
    ).toEqual(['Default', 'Fable 5.1', 'Opus 5.5', 'Sonnet 5.5']);
  });

  it('uses `Default` when the server does not identify the default model', () => {
    expect(buildModelOptions({ models: [] })).toEqual([{ name: '', label: 'Default' }]);
  });
});

describe('supportedEffort', () => {
  const opus = { name: 'opus', label: 'Opus', effort_levels: ['low' as const, 'high' as const] };

  it('keeps an effort level the model accepts', () => {
    expect(supportedEffort(opus, 'high')).toBe('high');
  });

  it('uses `medium` when supported, otherwise the first effort level', () => {
    const levels = (...effort_levels: AgentEffortLevel[]) => ({ ...opus, effort_levels });
    expect(supportedEffort(levels('low', 'medium', 'high'), 'max')).toBe('medium');
    expect(supportedEffort(opus, 'max')).toBe('low');
  });

  it('omits effort for models without effort levels', () => {
    expect(supportedEffort({ name: 'haiku', label: 'Haiku' }, 'high')).toBeUndefined();
    expect(supportedEffort(undefined, 'high')).toBeUndefined();
  });
});
