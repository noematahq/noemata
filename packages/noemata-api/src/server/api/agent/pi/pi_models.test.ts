import { describe, expect, it } from 'vitest';
import type { Model } from '@earendil-works/pi-ai';
import { piModelOption, piThinkingLevel, selectPiModel } from './pi_models.ts';

const model: Model<'openai-completions'> = {
  id: 'shared/model',
  name: 'Shared',
  provider: 'fixture',
  api: 'openai-completions',
  baseUrl: 'http://localhost',
  reasoning: true,
  input: ['text'],
  contextWindow: 128000,
  maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  thinkingLevelMap: {
    off: null,
    minimal: null,
    low: 'low',
    medium: null,
    high: 'high',
    xhigh: null,
    max: null,
  },
};

describe('Pi models', () => {
  it('qualifies model names and offers only supported effort levels', () => {
    expect(piModelOption(model)).toEqual({
      name: 'fixture/shared/model',
      label: 'Shared (fixture)',
      effort_levels: ['low', 'high'],
    });
    expect(piModelOption({ ...model, reasoning: false })).toEqual({
      name: 'fixture/shared/model',
      label: 'Shared (fixture)',
    });
    expect(piThinkingLevel('none')).toBe('off');
    expect(() => piThinkingLevel('ultra')).toThrow('does not support ultra');
  });
  it('selects exact provider-qualified IDs and refuses unknown models', () => {
    const other = { ...model, provider: 'other' };
    expect(selectPiModel([model, other], 'other/shared/model')).toBe(other);
    expect(() => selectPiModel([model], 'shared/model')).toThrow('unavailable');
  });
});
