import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from './frame_document_kind.ts';
import { MergedDocument } from './merged_document.ts';
import { collectUsedTypes } from './used_fragment_types.ts';

describe('a frame document', () => {
  test('registers every authored fragment with its JSON pointer', () => {
    const text = `{
  "page": {
    "@block/box": {
      "children": [
        { "@block/text": { "value": "hello" } }
      ]
    }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const root = doc.definition as unknown as {
      page: { '@block/box': { children: unknown[] } };
    };
    const box = root.page;
    const text0 = root.page['@block/box'].children[0] as object;

    expect(doc.getPointer(box)).toBe('/page');
    expect(doc.getPointer(text0)).toBe('/page/@block~1box/children/0');
    expect(doc.getFragment('/page')).toBe(box);
  });

  test('registers withBlock shorthand children as fragments of their own', () => {
    const text = `{
  "page": {
    "@block/context": {
      "extend": { "greeting": { "@expr/state": "hello" } },
      "@block/panel": {
        "title": "Greeting",
        "@block/text": { "text": "body" }
      }
    }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const root = doc.definition as unknown as {
      page: { '@block/context': { '@block/panel': { '@block/text': object } } };
    };
    const panelProps = root.page['@block/context']['@block/panel'];
    const textProps = panelProps['@block/text'];

    // The panel exists only as a property inside the context's props — no
    // single-key wrapper object — yet resolves to its own pointer, and the
    // pointer resolves back to a synthesized single-key fragment.
    expect(doc.getPointer(panelProps)).toBe('/page/@block~1context/@block~1panel');
    expect(doc.getFragment('/page/@block~1context/@block~1panel')).toEqual({
      '@block/panel': panelProps,
    });
    // Nested shorthand children register recursively.
    expect(doc.getPointer(textProps)).toBe('/page/@block~1context/@block~1panel/@block~1text');
    // Shorthand-only types are collected for module preloading.
    expect(collectUsedTypes(doc.definition).blocks.has('@block/panel')).toBe(true);
    expect(collectUsedTypes(doc.definition).blocks.has('@block/text')).toBe(true);
  });

  test('a single-key fragment nested at a @-typed key keeps its own registration', () => {
    const text = `{
  "page": {
    "@block/box": {
      "block": { "@block/text": { "value": "hello" } }
    }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const root = doc.definition as unknown as {
      page: { '@block/box': { block: { '@block/text': object } } };
    };
    // The wrapper is a real single-key fragment at a non-@ key; its props
    // must keep resolving to the wrapper's pointer, not gain a shorthand one.
    const textWrapper = root.page['@block/box'].block;
    const textProps = textWrapper['@block/text'];
    expect(doc.getPointer(textWrapper)).toBe('/page/@block~1box/block');
    expect(doc.getPointer(textProps)).toBe('/page/@block~1box/block');
  });

  test('registers @expr/* fragments alongside blocks', () => {
    const text = `{
  "page": {
    "@block/context": {
      "extend": {
        "timerange": { "@expr/state": { "defaults": "x" } }
      }
    }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const root = doc.definition as unknown as {
      page: { '@block/context': { extend: { timerange: object } } };
    };
    const binding = root.page['@block/context'].extend.timerange;
    expect(doc.getPointer(binding)).toBe('/page/@block~1context/extend/timerange');
  });

  test('collects distinct block, element, and expression types during the walk', () => {
    const text = `{
  "page": {
    "@block/box": {
      "children": [
        { "@block/text": { "value": { "@expr/get": "name" } } },
        { "@block/text": { "value": "literal" } },
        { "@element/static": { "children": [] } }
      ]
    }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    expect({
      blocks: [...collectUsedTypes(doc.definition).blocks].sort(),
      elements: [...collectUsedTypes(doc.definition).elements].sort(),
      expressions: [...collectUsedTypes(doc.definition).expressions].sort(),
    }).toEqual({
      blocks: ['@block/box', '@block/text'],
      elements: ['@element/static'],
      expressions: ['@expr/get'],
    });
  });

  test('primitive-valued shorthand still contributes its type for preloading', () => {
    // `"@block/text": "body"` has no object identity to register, but its
    // reducer must still preload like any other used type.
    const text = `{
  "page": {
    "@block/panel": { "title": "Note", "@block/text": "body" }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    expect(collectUsedTypes(doc.definition).blocks.has('@block/text')).toBe(true);
  });

  test('escapes RFC 6901 special characters in keys', () => {
    const text = `{
  "a/b": { "@block/x": { "n": 1 } },
  "c~d": { "@block/y": { "n": 2 } }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const root = doc.definition as unknown as Record<string, object>;
    expect(doc.getPointer(root['a/b']!)).toBe('/a~1b');
    expect(doc.getPointer(root['c~d']!)).toBe('/c~0d');
  });

  test('does not register objects with multiple keys or non-fragment keys', () => {
    const text = `{
  "@block/foo": { "k": 1 },
  "extra": 2
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    expect(doc.getPointer(doc.definition as unknown as object)).toBeUndefined();
  });

  test('records 1-based line and column for each fragment', () => {
    const text = `{
  "page": {
    "@block/text": { "value": "x" }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const location = doc.getLocation('/page');
    expect(location).toBeDefined();
    expect(location!.line).toBe(2);
    expect(location!.column).toBe(11);
  });

  test('getSnippet returns the fragment source plus context lines', () => {
    const text = `{
  "head": "x",
  "page": {
    "@block/text": { "value": "y" }
  },
  "tail": "z"
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const snippet = doc.sources[0].getSnippet('/page', 1);
    expect(snippet).toBeDefined();
    // Lines are sliced out of the source text, so pin their content too — not
    // just their numbering.
    expect(snippet!.lines).toEqual([
      { lineNumber: 2, text: '  "head": "x",' },
      { lineNumber: 3, text: '  "page": {' },
      { lineNumber: 4, text: '    "@block/text": { "value": "y" }' },
      { lineNumber: 5, text: '  },' },
      { lineNumber: 6, text: '  "tail": "z"' },
    ]);
  });

  test('getSnippet reaches the final line, which has no trailing newline', () => {
    const text = `{
  "page": {
    "@block/text": { "value": "y" }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const snippet = doc.sources[0].getSnippet('/page', 2);
    expect(snippet!.lines.at(-1)).toEqual({ lineNumber: 5, text: '}' });
  });

  test('formatSnippet renders line-numbered output with target marker', () => {
    const text = `{
  "head": "x",
  "page": {
    "@block/text": { "value": "y" }
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const formatted = doc.formatSnippet('/page', 1);
    expect(formatted).toContain('> 3 |');
    expect(formatted).toContain('  4 |');
    expect(formatted).toContain('  5 |');
  });

  test('formatSnippet caps output at maxLines with a middle ellipsis', () => {
    const innerLines = Array.from({ length: 50 }, (_, i) => `    "k${i}": ${i}`).join(',\n');
    const text = `{
  "page": {
${innerLines}
  }
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const formatted = doc.formatSnippet('/page', 2, 10);
    expect(formatted).not.toBeNull();
    const lines = formatted!.split('\n');
    expect(lines.length).toBe(10);
    expect(lines.some((l) => l.includes('| ...'))).toBe(true);
    expect(lines.some((l) => l.includes('>  2 |'))).toBe(true);
  });

  test('dispose clears Map-backed lookups', () => {
    const text = `{ "@block/x": {} }`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    // A merged document is not disposed; its parsed source file is.
    const [source] = doc.sources;
    expect(source.getFragment('')).toBeDefined();
    source.dispose();
    expect(source.getFragment('')).toBeUndefined();
    expect(source.getLocation('')).toBeUndefined();
  });

  test('handles arrays of fragments', () => {
    const text = `[
  { "@block/a": {} },
  { "@block/b": {} }
]`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });
    const arr = doc.definition as unknown as object[];
    expect(doc.getPointer(arr[0]!)).toBe('/0');
    expect(doc.getPointer(arr[1]!)).toBe('/1');
  });

  describe('use-ref normalization', () => {
    test('rewrites relative `./` refs to fully-qualified workspace paths', () => {
      const text = JSON.stringify({
        page: {
          '@block/use': './buttons.templates.json#primary',
        },
      });
      const doc = MergedDocument.fromText(frameDocumentKind, text, {
        path: '@frames/services/index.frame.json',
        cached: testInterning.cached,
      });
      const page = (doc.definition as unknown as { page: { '@block/use': string } }).page;
      expect(page['@block/use']).toBe('@frames/services/buttons.templates.json#primary');
      expect([...doc.refs.templateFiles]).toEqual(['@frames/services/buttons.templates.json']);
    });

    test('resolves bare refs against the file location', () => {
      const text = JSON.stringify({
        page: { '@block/use': 'shared/buttons.templates.json#x' },
      });
      const doc = MergedDocument.fromText(frameDocumentKind, text, {
        path: '@frames/services/index.frame.json',
        cached: testInterning.cached,
      });
      const page = (doc.definition as unknown as { page: { '@block/use': string } }).page;
      expect(page['@block/use']).toBe('@frames/services/shared/buttons.templates.json#x');
      expect([...doc.refs.templateFiles]).toEqual([
        '@frames/services/shared/buttons.templates.json',
      ]);
    });

    test('leaves already-qualified refs alone', () => {
      const text = JSON.stringify({
        page: { '@block/use': '@frames/shared/x.templates.json#y' },
      });
      const doc = MergedDocument.fromText(frameDocumentKind, text, {
        path: '@frames/main.frame.json',
        cached: testInterning.cached,
      });
      const page = (doc.definition as unknown as { page: { '@block/use': string } }).page;
      expect(page['@block/use']).toBe('@frames/shared/x.templates.json#y');
      expect([...doc.refs.templateFiles]).toEqual(['@frames/shared/x.templates.json']);
    });

    test('throws for a relative use-ref when path is not inside @frames/', () => {
      const text = JSON.stringify({ page: { '@block/use': './buttons.templates.json#primary' } });
      expect(() =>
        MergedDocument.fromText(frameDocumentKind, text, {
          path: '/elsewhere/main.frame.json',
          cached: testInterning.cached,
        }),
      ).toThrow(/not inside @frames/);
    });
  });

  test('registers a source location for every node, not just fragments', () => {
    const text = `{
  "title": "hello",
  "items": [
    { "column": "serviceName", "type": "string" }
  ]
}`;
    const doc = MergedDocument.fromText(frameDocumentKind, text, {
      path: '@frames/test.frame.json',
      cached: testInterning.cached,
    });

    // Primitive field.
    expect(doc.getLocation('/title')).toMatchObject({ line: 2, column: 12 });

    // Array.
    expect(doc.getLocation('/items')).toMatchObject({ line: 3, column: 12 });

    // Array element (plain object, not fragment-keyed).
    expect(doc.getLocation('/items/0')).toMatchObject({ line: 4, column: 5 });

    // Deep primitive.
    expect(doc.getLocation('/items/0/column')).toMatchObject({ line: 4, column: 17 });
  });
});
