import { describe, expect, it } from 'vitest';
import type { ServiceKind } from './service_kind.ts';
import { applyServiceSelection, parseServiceNames } from './service_selection.ts';
import { InvalidServiceSelectionError } from './service_selection_errors.ts';

describe('parseServiceNames — --only / --except parsing', () => {
  it('maps user-facing names to internal service kinds', () => {
    expect([...parseServiceNames('db,collector,server')].sort()).toEqual([
      'clickhouse',
      'collector',
      'noemata',
    ]);
  });

  it('tolerates whitespace and duplicates', () => {
    expect([...parseServiceNames(' db , db , server ')].sort()).toEqual(['clickhouse', 'noemata']);
  });

  it('throws naming the unknown tokens', () => {
    expect(() => parseServiceNames('db,sync,bogus')).toThrowError(InvalidServiceSelectionError);
    try {
      parseServiceNames('sync');
    } catch (err) {
      expect(InvalidServiceSelectionError.is(err)).toBe(true);
      expect((err as InvalidServiceSelectionError).invalid).toEqual(['sync']);
    }
  });

  it('throws on an empty selection', () => {
    expect(() => parseServiceNames('')).toThrowError(InvalidServiceSelectionError);
    expect(() => parseServiceNames('  ,  ')).toThrowError(InvalidServiceSelectionError);
  });
});

describe('applyServiceSelection', () => {
  const managed: ServiceKind[] = ['clickhouse', 'collector', 'noemata'];

  it('returns the managed list unchanged when no selection is given', () => {
    expect(applyServiceSelection(managed, undefined)).toEqual(managed);
  });

  it('keeps only the included services (--only)', () => {
    expect(
      applyServiceSelection(managed, { include: new Set(['clickhouse', 'collector']) }),
    ).toEqual(['clickhouse', 'collector']);
  });

  it('drops the excluded services, leaving the rest (--except)', () => {
    expect(applyServiceSelection(managed, { exclude: new Set(['clickhouse']) })).toEqual([
      'collector',
      'noemata',
    ]);
  });
});
