import { expect, test, describe } from 'vitest';
import { ts } from './tiny_schema.ts';
import { assertDocumentSetSatisfiable } from './serialize.ts';

describe('ts.document', () => {
  test('a definition referenced across documents becomes an external $ref', () => {
    const blocks = ts.document({ $id: 'blocks.json' });
    const frames = ts.document({ $id: 'frames.json' });

    const block = blocks.def('Block', ts.robject({ kind: ts.string() }));
    const frame = frames.def('Frame', ts.robject({ root: ts.lazy(() => block) }));

    const { doc, dependencies } = frames.serializeWithDependencies({ root: frame });

    // The frames document refs Block in the blocks document by its $id...
    expect(doc.$defs.Frame).toMatchObject({
      properties: { root: { $ref: 'blocks.json#/$defs/Block' } },
    });
    // ...and does NOT inline Block's body into its own $defs.
    expect(Object.keys(doc.$defs)).toEqual(['Frame']);
    // The blocks document is reported as a dependency.
    expect([...dependencies].map((d) => d.$id)).toEqual(['blocks.json']);
  });

  test('the owning document inlines its own definitions', () => {
    const blocks = ts.document({ $id: 'blocks.json' });
    const block = blocks.def('Block', ts.robject({ kind: ts.string() }));

    const doc = blocks.serialize();

    expect(doc.$id).toBe('blocks.json');
    expect(doc.$defs.Block).toMatchObject({ properties: { kind: { type: 'string' } } });
    // A library document with no root has no top-level constraint.
    expect(Object.keys(doc).filter((k) => k !== '$id' && k !== '$defs')).toEqual([]);
    // Self-references stay local.
    void block;
  });

  test('unowned (ts.def) definitions are inlined wherever reached', () => {
    const blocks = ts.document({ $id: 'blocks.json' });
    const frames = ts.document({ $id: 'frames.json' });

    const block = blocks.def('Block', ts.robject({ kind: ts.string() }));
    // FrameParam belongs to no document, so it should inline into frames.json.
    const frameParam = ts.def('FrameParam', ts.robject({ column: ts.string() }));
    const frame = frames.def(
      'Frame',
      ts.robject({ root: ts.lazy(() => block), param: frameParam }),
    );

    const doc = frames.serialize({ root: frame });

    expect(new Set(Object.keys(doc.$defs))).toEqual(new Set(['Frame', 'FrameParam']));
    expect(doc.$defs.Frame).toMatchObject({
      properties: {
        root: { $ref: 'blocks.json#/$defs/Block' },
        param: { $ref: '#/$defs/FrameParam' },
      },
    });
  });

  test('toValidator bundles dependency documents so cross-document $refs resolve', () => {
    const blocks = ts.document({ $id: 'blocks.json' });
    const frames = ts.document({ $id: 'frames.json' });

    const block = blocks.def(
      'Block',
      ts.robject({ kind: ts.string() }, { additionalProperties: false }),
    );
    const frame = frames.def(
      'Frame',
      ts.robject({ root: ts.lazy(() => block) }, { additionalProperties: false }),
    );

    const validator = frames.toValidator({ root: frame });

    expect(validator.validate({ root: { kind: 'box' } }).valid).toBe(true);
    expect(validator.validate({ root: { wrong: 'box' } }).valid).toBe(false);
    expect(validator.validate({ root: 'not-an-object' }).valid).toBe(false);
  });

  test('cross-document allOf unsatisfiability is caught by the set check, not the per-document one', () => {
    const b = ts.document({ $id: 'b.json' });
    const a = ts.document({ $id: 'a.json' });

    // A closed object in document B...
    const closed = b.def('Closed', ts.robject({ x: ts.string() }, { additionalProperties: false }));
    // ...composed in document A with a sibling that requires a key B doesn't allow.
    // The lazy keeps the closed branch opaque to ts.allOf's construction-time
    // check, and the cross-document boundary keeps it opaque to A's per-document
    // satisfiability check — so only the assembled-set check can see the conflict.
    const combo = a.def('Combo', ts.allOf([ts.lazy(() => closed), ts.robject({ y: ts.string() })]));

    const aDoc = a.serialize({ root: combo });
    const bDoc = b.serialize();

    // Per-document: A's check can't resolve b.json#/$defs/Closed, so it passes.
    // (aDoc was produced without throwing, which is itself the per-doc pass.)
    expect(aDoc.$defs.Combo).toBeDefined();

    // Assembled set: the foreign closed branch is now resolvable, so the
    // impossible composition is rejected.
    expect(() => assertDocumentSetSatisfiable([aDoc, bDoc])).toThrow(/closed/i);
  });
});
