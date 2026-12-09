import { describe, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { createValidatorFromSchema, ts } from '@noemata/tinyschema';
import { SourceDocument } from '../document/source_document.ts';
import { collectSchemaCheck, collectSchemaIssues } from './collect_schema_issues.ts';

/**
 * A minimal concrete {@link SourceDocument}: these tests cover the
 * memoization mechanics, not frames-schema semantics (those live in
 * `validate_frame_definition.test.ts`), so a small schema keeps them fast and
 * the failures readable.
 */
class TestDocument extends SourceDocument<unknown> {
  static fromText(text: string): TestDocument {
    return super.parseSource<unknown, TestDocument>(text, testInterning.cached, (doc) => {
      doc.path = '@frames/test.json';
    });
  }
}

const schema = ts.object({ a: ts.string() }, { required: ['a'] });

function makeValidator() {
  return createValidatorFromSchema(schema, { $id: 'CollectSchemaIssuesTest' });
}

function documentOf(value: unknown): TestDocument {
  return TestDocument.fromText(JSON.stringify(value, null, 2));
}

describe('collectSchemaIssues', () => {
  it('reports schema issues for an invalid document', () => {
    const issues = collectSchemaIssues(documentOf({ a: 42 }), makeValidator());
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((issue) => issue.kind === 'schema')).toBe(true);
  });

  it('reports nothing for a valid document', () => {
    expect(collectSchemaIssues(documentOf({ a: 'ok' }), makeValidator())).toEqual([]);
  });

  it.each([
    { text: '{"a":"ok",}', schema: 'valid', kinds: ['json_syntax'], calls: 1 },
    { text: '{"a":42,}', schema: 'invalid', kinds: ['json_syntax', 'schema'], calls: 1 },
    { text: '{"a":"ok",', schema: 'partial', kinds: ['json_syntax'], calls: 0 },
    {
      text: '{"a":"ok","block":{"@block/frame":"../../outside"}}',
      schema: 'valid',
      kinds: ['frame_reference'],
      calls: 1,
    },
  ])(
    'keeps structural status separate from diagnostics for $text',
    ({ text, schema, kinds, calls }) => {
      const validator = makeValidator();
      const spy = vi.spyOn(validator, 'validate');
      const document = TestDocument.fromText(text);

      const check = collectSchemaCheck(document, validator);

      expect({ schema: check.schema, kinds: check.issues.map((issue) => issue.kind) }).toEqual({
        schema,
        kinds,
      });
      expect(collectSchemaCheck(document, validator)).toBe(check);
      expect(spy).toHaveBeenCalledTimes(calls);
    },
  );

  describe('memoization', () => {
    it('validates a given document once per validator', () => {
      const validator = makeValidator();
      const spy = vi.spyOn(validator, 'validate');
      const document = documentOf({ a: 'ok' });

      collectSchemaIssues(document, validator);
      collectSchemaIssues(document, validator);
      collectSchemaIssues(document, validator);

      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('replays the issues of an invalid document rather than re-deriving them', () => {
      const validator = makeValidator();
      const document = documentOf({ a: 42 });

      const first = collectSchemaIssues(document, validator);
      const second = collectSchemaIssues(document, validator);

      expect(second).toEqual(first);
      expect(second.length).toBeGreaterThan(0);
    });

    it('re-validates a different document instance with the same content', () => {
      const validator = makeValidator();
      const spy = vi.spyOn(validator, 'validate');

      collectSchemaIssues(documentOf({ a: 'ok' }), validator);
      collectSchemaIssues(documentOf({ a: 'ok' }), validator);

      // Identity is the key, so two parses of the same text are two documents.
      // This is what keeps an edited file from ever hitting a memoized result.
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it('keys on the validator, so one document is checked against each schema', () => {
      const document = documentOf({ a: 'ok' });
      const first = makeValidator();
      const second = createValidatorFromSchema(ts.object({ b: ts.string() }, { required: ['b'] }), {
        $id: 'CollectSchemaIssuesTestOther',
      });

      expect(collectSchemaIssues(document, first)).toEqual([]);
      expect(collectSchemaIssues(document, second).length).toBeGreaterThan(0);
    });

    it('hands each caller its own array to extend', () => {
      const validator = makeValidator();
      const document = documentOf({ a: 'ok' });

      // Each validation call returns a fresh issues array.
      const first = collectSchemaIssues(document, validator);
      first.push({ kind: 'missing_ref_target', message: 'caller-added', pointer: '/view' });

      expect(collectSchemaIssues(document, validator)).toEqual([]);
    });
  });
});
