import { describe, expect, test } from 'vitest';
import { ts } from '@noemata/tinyschema';
import {
  admittedExpressions,
  assertPolymorphicValuePositions,
} from '@noemata/frames-schema/blocks/nodes/expressions/expression_output.ts';
import { narrowedExpressionDefinitions } from '@noemata/frames-schema/blocks/nodes/expressions/narrowed_expression.ts';
import {
  AUTHORED_EXPR_IDS,
  EXPR_IDS,
} from '@noemata/frames-schema/blocks/nodes/expressions/expression_ids.ts';

describe('AUTHORED_EXPR_IDS', () => {
  test('omits the expressions a document cannot express', () => {
    expect(EXPR_IDS.filter((id) => !AUTHORED_EXPR_IDS.includes(id))).toEqual([
      '@expr/_derive',
      '@expr/_fn',
      '@expr/raw',
    ]);
  });
});

describe('assertPolymorphicValuePositions', () => {
  test('accepts a bag that covers every polymorphic expression', () => {
    expect(() => assertPolymorphicValuePositions([...AUTHORED_EXPR_IDS])).not.toThrow();
  });

  test('names the polymorphic expressions a bag forgot', () => {
    expect(() => assertPolymorphicValuePositions(['@expr/case'])).toThrow(/@expr\/state/);
  });
});

describe('admittedExpressions', () => {
  test('narrows nothing when every authored expression is admitted', () => {
    expect(admittedExpressions('any', undefined)).toBeNull();
  });

  test('names the admitted set after the JSON types that produced it', () => {
    expect(admittedExpressions(new Set(['string'] as const), undefined)?.signature).toBe('String');
    expect(admittedExpressions(new Set(['string'] as const), ['object'])?.signature).toBe(
      'StringFromObject',
    );
  });

  test('rejects an expression whose output cannot inhabit the slot', () => {
    const admitted = admittedExpressions(new Set(['string'] as const), undefined);
    expect(admitted?.ids).not.toContain('@expr/query');
    // Overlap, not containment: a handlebars template *could* be a valid string.
    expect(admitted?.ids).toContain('@expr/handlebars');
  });
});

describe('narrowedExpressionDefinitions', () => {
  const admitted = admittedExpressions(new Set(['string'] as const), undefined)!;

  test('reuses one pair across slots with the same admitted set', () => {
    const owner = ts.document({ $id: 'scope.json' });
    expect(narrowedExpressionDefinitions(owner, admitted)).toBe(
      narrowedExpressionDefinitions(owner, admitted),
    );
  });

  test('does not hand one document a definition owned by another', () => {
    const first = narrowedExpressionDefinitions(ts.document({ $id: 'a.json' }), admitted);
    const second = narrowedExpressionDefinitions(ts.document({ $id: 'b.json' }), admitted);
    expect(second.head).not.toBe(first.head);
  });
});
