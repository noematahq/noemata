import { describe, expect, it } from 'vitest';
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import { toAgentModels } from './claude_code_models.ts';

const DEFAULT: ModelInfo = {
  value: 'default',
  resolvedModel: 'claude-opus-5-5',
  displayName: 'Default (recommended)',
  description: 'Opus 5.5 · Best for everyday, complex tasks',
  supportedEffortLevels: ['low', 'medium', 'high'],
};
const OPUS: ModelInfo = {
  value: 'opus',
  resolvedModel: 'claude-opus-5-5',
  displayName: 'Opus 5.5',
  description: 'Best for everyday, complex tasks',
  supportedEffortLevels: ['low', 'medium', 'high'],
};
const HAIKU: ModelInfo = {
  value: 'haiku',
  resolvedModel: 'claude-haiku-4-5-20251001',
  displayName: 'Haiku 4.5',
  description: 'Fastest for quick answers',
};

describe('toAgentModels', () => {
  it('labels the default model with the option that resolves to the same model', () => {
    expect(toAgentModels([DEFAULT, OPUS, HAIKU])).toEqual({
      models: [
        { name: 'opus', label: 'Opus 5.5', effort_levels: ['low', 'medium', 'high'] },
        { name: 'haiku', label: 'Haiku 4.5' },
      ],
      default_model: { label: 'Opus 5.5', effort_levels: ['low', 'medium', 'high'] },
    });
  });

  it('labels the default model with its resolved ID when no option resolves to it', () => {
    expect(toAgentModels([DEFAULT, HAIKU])).toEqual({
      models: [{ name: 'haiku', label: 'Haiku 4.5' }],
      default_model: { label: 'claude-opus-5-5', effort_levels: ['low', 'medium', 'high'] },
    });
  });

  it('orders reported efforts according to Claude Code', () => {
    expect(
      toAgentModels([{ ...OPUS, supportedEffortLevels: ['max', 'low', 'xhigh', 'high'] }]).models[0]
        .effort_levels,
    ).toEqual(['low', 'high', 'xhigh', 'max']);
  });

  it('reports no default model when Claude Code does not resolve one', () => {
    expect(toAgentModels([{ ...DEFAULT, resolvedModel: undefined }, HAIKU])).toEqual({
      models: [{ name: 'haiku', label: 'Haiku 4.5' }],
    });
  });
});
