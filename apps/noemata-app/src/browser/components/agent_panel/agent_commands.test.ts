import { describe, expect, it } from 'vitest';
import { commandMenu, resolveDraft } from './agent_commands.ts';

/** Command names a menu result offers, for compact assertions. */
function names(commands: ReturnType<typeof commandMenu>): string[] | undefined {
  return commands?.map((command) => command.name);
}

describe('commandMenu', () => {
  it('offers all commands for a bare slash and prefix-matches the token', () => {
    expect(names(commandMenu('/'))).toEqual(['clear']);
    expect(names(commandMenu('/c'))).toEqual(['clear']);
    expect(commandMenu('/f')).toBeUndefined();
    expect(commandMenu('/FAST')).toBeUndefined();
  });

  it('hides once the command is complete or the draft is not a bare token', () => {
    expect(commandMenu('/fast ')).toBeUndefined(); // a space closes the menu
    expect(commandMenu('/fast hello')).toBeUndefined();
    expect(commandMenu('/zzz')).toBeUndefined(); // no prefix match
    expect(commandMenu('hello')).toBeUndefined();
    expect(commandMenu('')).toBeUndefined();
  });
});

describe('resolveDraft', () => {
  const context = {
    selectedModel: 'claude-opus-4-8',
    selectedEffort: 'high' as const,
  };

  it('sends an unknown command verbatim with the selected model and effort', () => {
    expect(resolveDraft('/fast hi', context)).toEqual({
      turn: {
        text: '/fast hi',
        model: 'claude-opus-4-8',
        effort: 'high',
      },
    });
  });

  it('sends a plain message with the selected model and effort and no thinking override', () => {
    expect(resolveDraft('  what is the time?  ', context)).toEqual({
      turn: {
        text: 'what is the time?',
        model: 'claude-opus-4-8',
        effort: 'high',
      },
    });
  });

  it('sends no effort when the selected model takes none', () => {
    expect(resolveDraft('hi', { ...context, selectedEffort: undefined })).toEqual({
      turn: {
        text: 'hi',
        model: 'claude-opus-4-8',
      },
    });
  });

  it('starts a new conversation for /clear, with or without a title', () => {
    expect(resolveDraft('/clear', context)).toEqual({ clear: {} });
    expect(resolveDraft('/clear  ', context)).toEqual({ clear: {} });
    expect(resolveDraft('/clear checkout errors', context)).toEqual({
      clear: { title: 'checkout errors' },
    });
  });

  it('declines an empty draft', () => {
    expect(resolveDraft('   ', context)).toBeUndefined();
  });
});
