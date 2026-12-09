import { describe, expect, it } from 'vitest';
import { escapeHtml, leadingIndentWidth, splitHighlightedLines } from './code_lines.ts';

describe('splitHighlightedLines', () => {
  it('closes and reopens spans that cross line breaks', () => {
    expect(
      splitHighlightedLines(
        '<span class="hljs-keyword">SELECT</span> a\n<span class="hljs-comment">/* one\ntwo */</span> b',
      ),
    ).toEqual([
      '<span class="hljs-keyword">SELECT</span> a',
      '<span class="hljs-comment">/* one</span>',
      '<span class="hljs-comment">two */</span> b',
    ]);
  });

  it('keeps nested spans balanced on every line', () => {
    expect(splitHighlightedLines('<span class="a"><span class="b">x\ny</span>\nz</span>')).toEqual([
      '<span class="a"><span class="b">x</span></span>',
      '<span class="a"><span class="b">y</span></span>',
      '<span class="a">z</span>',
    ]);
  });

  it('returns one empty string per empty line', () => {
    expect(splitHighlightedLines('a\n\nb')).toEqual(['a', '', 'b']);
  });
});

describe('escapeHtml', () => {
  it('escapes markup characters', () => {
    expect(escapeHtml('a < b && "c"')).toBe('a &lt; b &amp;&amp; &quot;c&quot;');
  });
});

describe('leadingIndentWidth', () => {
  it('counts leading spaces and tabs in characters', () => {
    expect(['"a": 1', '    "b": 2', '\t"c": 3', '  \t', ''].map(leadingIndentWidth)).toEqual([
      0, 4, 8, 10, 0,
    ]);
  });
});
