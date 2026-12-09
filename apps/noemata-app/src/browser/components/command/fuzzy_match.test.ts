import { describe, expect, it } from 'vitest';
import { fuzzyMatch } from './fuzzy_match.ts';

describe('fuzzyMatch', () => {
  it('returns score 0 for empty query', () => {
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0 });
  });

  it('returns null when query is longer than target', () => {
    expect(fuzzyMatch('longquery', 'abc')).toBeNull();
  });

  it('returns null when characters cannot be matched in order', () => {
    expect(fuzzyMatch('xyz', 'apm/service.json')).toBeNull();
  });

  it('matches characters in order with gaps', () => {
    const result = fuzzyMatch('svc', 'apm/service.json');
    expect(result).not.toBeNull();
    expect(result!.score).toBeGreaterThan(0);
  });

  it('matches exact substrings', () => {
    const result = fuzzyMatch('service', 'apm/service.json');
    expect(result).not.toBeNull();
  });

  it('is case-insensitive', () => {
    const result = fuzzyMatch('README', 'readme.md');
    expect(result).not.toBeNull();
  });

  it('scores word-boundary matches higher', () => {
    // "si" starting at boundary `/s` should score higher than mid-word
    const boundary = fuzzyMatch('s', '/service');
    const midWord = fuzzyMatch('s', 'xsyz');
    expect(boundary).not.toBeNull();
    expect(midWord).not.toBeNull();
    expect(boundary!.score).toBeGreaterThan(midWord!.score);
  });

  it('scores consecutive matches higher', () => {
    const consecutive = fuzzyMatch('ab', 'xabx');
    const gapped = fuzzyMatch('ab', 'xaxb');
    expect(consecutive).not.toBeNull();
    expect(gapped).not.toBeNull();
    expect(consecutive!.score).toBeGreaterThan(gapped!.score);
  });

  it('prefers shorter targets (more specific matches)', () => {
    const short = fuzzyMatch('a', 'ab');
    const long = fuzzyMatch('a', 'a_very_long_path');
    expect(short).not.toBeNull();
    expect(long).not.toBeNull();
    expect(short!.score).toBeGreaterThan(long!.score);
  });

  it('matches path-like patterns', () => {
    expect(fuzzyMatch('fdt', 'frame_detail_page.tsx')).not.toBeNull();
    expect(fuzzyMatch('cmd', 'command_modal.tsx')).not.toBeNull();
  });
});
