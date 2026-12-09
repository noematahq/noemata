import { describe, expect, it } from 'vitest';
import { applyEdits } from '@noemata/sql/placeholders.ts';
import { scanPlaceholders } from './placeholders.ts';

describe('scanPlaceholders', () => {
  it('finds placeholders with their offsets and types as written', () => {
    const sql =
      "SELECT {a:String}, {b : Array(Tuple(UInt8, UInt8))}, '{c:String}' FROM {db:Identifier}.t -- {d:X}";
    expect(scanPlaceholders(sql)).toEqual([
      { name: 'a', type: 'String', start: 7, end: 17 },
      { name: 'b', type: 'Array(Tuple(UInt8, UInt8))', start: 19, end: 51 },
      { name: 'db', type: 'Identifier', start: 71, end: 86 },
    ]);
  });

  it('skips braces that are not placeholders', () => {
    expect(scanPlaceholders("SELECT 1 SETTINGS x = {'k': 'v'}")).toEqual([]);
    expect(scanPlaceholders("SELECT {'k':String}")).toEqual([]);
    expect(scanPlaceholders('SELECT 1')).toEqual([]);
    expect(scanPlaceholders("SELECT {a:String} FROM 'open")).toEqual([]);
  });

  it('applies edits right to left', () => {
    expect(
      applyEdits('abcdef', [
        { start: 4, end: 5, value: 'E' },
        { start: 0, end: 1, value: 'A' },
      ]),
    ).toBe('AbcdEf');
  });
});
