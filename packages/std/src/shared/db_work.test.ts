import { describe, expect, it } from 'vitest';
import {
  DB_QUERY_KIND_CLASS,
  DEFAULT_QUERY_KIND,
  declaredQueryKind,
  isQueued,
  parseQueryKind,
  workClassOf,
} from './db_work.ts';

describe('the scheduling policy', () => {
  it('classifies all kinds and exempts only keystroke work from the queue', () => {
    const policy = Object.fromEntries(
      (Object.keys(DB_QUERY_KIND_CLASS) as Array<keyof typeof DB_QUERY_KIND_CLASS>)
        .sort()
        .map((kind) => [kind, { class: workClassOf(kind), queued: isQueued(kind) }]),
    );
    expect(policy).toEqual({
      action: { class: 'foreground', queued: true },
      admin: { class: 'foreground', queued: true },
      autocomplete: { class: 'interactive', queued: false },
      coordination: { class: 'foreground', queued: true },
      file_store: { class: 'foreground', queued: true },
      panel: { class: 'foreground', queued: true },
      schema: { class: 'interactive', queued: false },
      workflow: { class: 'background', queued: true },
    });
  });
});

describe('parseQueryKind', () => {
  it('accepts a kind the policy table declares', () => {
    expect(parseQueryKind('autocomplete')).toBe('autocomplete');
  });

  it('rejects anything else, however plausible', () => {
    // A kind arrives over the wire on a relayed request, so this is the guard
    // between a client's claim and what the scheduler acts on.
    expect(parseQueryKind('background')).toBeUndefined();
    expect(parseQueryKind('constructor')).toBeUndefined();
    expect(parseQueryKind('')).toBeUndefined();
    expect(parseQueryKind(null)).toBeUndefined();
    expect(parseQueryKind(undefined)).toBeUndefined();
  });
});

describe('declaredQueryKind', () => {
  it('honours a kind a client put on the wire', () => {
    expect(declaredQueryKind('autocomplete')).toBe('autocomplete');
  });

  it('takes the first of a repeated header', () => {
    // HTTP permits the same header twice and Node surfaces that as an array.
    expect(declaredQueryKind(['schema', 'panel'])).toBe('schema');
  });

  it('falls back for anything it does not recognise', () => {
    // The cautious end of the scale: silence must not buy an exemption.
    expect(declaredQueryKind(undefined)).toBe(DEFAULT_QUERY_KIND);
    expect(declaredQueryKind(null)).toBe(DEFAULT_QUERY_KIND);
    expect(declaredQueryKind('constructor')).toBe(DEFAULT_QUERY_KIND);
    expect(declaredQueryKind([])).toBe(DEFAULT_QUERY_KIND);
  });
});
