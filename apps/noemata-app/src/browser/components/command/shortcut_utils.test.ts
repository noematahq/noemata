import { describe, it, expect } from 'vitest';
import { matchesShortcut, formatShortcut } from './shortcut_utils.ts';

function keyEvent(overrides: Partial<KeyboardEvent> & { key: string }): KeyboardEvent {
  return {
    key: overrides.key,
    metaKey: overrides.metaKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    altKey: overrides.altKey ?? false,
  } as KeyboardEvent;
}

describe('matchesShortcut', () => {
  it('matches a simple key', () => {
    expect(matchesShortcut(keyEvent({ key: 'k' }), { key: 'k' })).toBe(true);
  });

  it('is case-insensitive', () => {
    expect(matchesShortcut(keyEvent({ key: 'K' }), { key: 'k' })).toBe(true);
  });

  it('requires meta when specified', () => {
    expect(matchesShortcut(keyEvent({ key: 'k', metaKey: true }), { key: 'k', meta: true })).toBe(
      true,
    );

    expect(matchesShortcut(keyEvent({ key: 'k' }), { key: 'k', meta: true })).toBe(false);
  });

  it('treats ctrlKey as equivalent to meta', () => {
    expect(matchesShortcut(keyEvent({ key: 'k', ctrlKey: true }), { key: 'k', meta: true })).toBe(
      true,
    );
  });

  it('rejects meta when not specified', () => {
    expect(matchesShortcut(keyEvent({ key: 'k', metaKey: true }), { key: 'k' })).toBe(false);
  });

  it('matches shift modifier', () => {
    expect(matchesShortcut(keyEvent({ key: 'p', shiftKey: true }), { key: 'p', shift: true })).toBe(
      true,
    );

    expect(matchesShortcut(keyEvent({ key: 'p', shiftKey: true }), { key: 'p' })).toBe(false);
  });

  it('matches alt modifier', () => {
    expect(matchesShortcut(keyEvent({ key: 'n', altKey: true }), { key: 'n', alt: true })).toBe(
      true,
    );
  });

  it('matches combined modifiers', () => {
    expect(
      matchesShortcut(keyEvent({ key: 'p', metaKey: true, shiftKey: true }), {
        key: 'p',
        meta: true,
        shift: true,
      }),
    ).toBe(true);
  });
});

describe('formatShortcut', () => {
  it('formats a simple key', () => {
    expect(formatShortcut({ key: 'k' })).toBe('K');
  });

  it('formats meta + key', () => {
    expect(formatShortcut({ key: 'k', meta: true })).toBe('⌘K');
  });

  it('formats all modifiers', () => {
    expect(formatShortcut({ key: 'p', meta: true, alt: true, shift: true })).toBe('⌘⌥⇧P');
  });
});
