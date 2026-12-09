import { expect, it } from 'vitest';
import { AST_REGIONS_FINGERPRINT, astFormatFingerprint } from './ast_format.ts';

const SHAPES = [{ name: 'Select', form: 'record', fields: [{ name: 'columns', type: 'list' }] }];

it('changes the fingerprint when a shape of the dialect changes, and keeps it for shapes of the same content', () => {
  const base = astFormatFingerprint(SHAPES);
  const altered = {
    'another name of a shape': astFormatFingerprint([{ ...SHAPES[0], name: 'Query' }]),
    'another form of a shape': astFormatFingerprint([{ ...SHAPES[0], form: 'list' }]),
    'another field of a shape': astFormatFingerprint([
      { ...SHAPES[0], fields: [{ name: 'columns', type: 'record' }] },
    ]),
    'another shape': astFormatFingerprint([
      ...SHAPES,
      { name: 'Union', form: 'record', fields: [] },
    ]),
    'no shape': AST_REGIONS_FINGERPRINT,
  };
  expect({
    safe: Number.isSafeInteger(base),
    same: astFormatFingerprint(structuredClone(SHAPES)) === base,
    altered: Object.fromEntries(
      Object.entries(altered).map(([name, fingerprint]) => [name, fingerprint !== base]),
    ),
    distinct: new Set(Object.values(altered)).size,
  }).toEqual({
    safe: true,
    same: true,
    altered: Object.fromEntries(Object.keys(altered).map((name) => [name, true])),
    distinct: Object.keys(altered).length,
  });
});
