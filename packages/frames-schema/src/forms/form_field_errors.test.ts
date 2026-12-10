import { expect, it } from 'vitest';
import { formFieldValueError } from './form_field_errors.ts';

it('checks text against its pattern and leaves an empty optional value valid', () => {
  const field = { key: 'owner', text: { pattern: '^[A-Za-z0-9_-]+$(?![\\s\\S])' } };
  expect(
    Object.fromEntries(
      ['acme-inc', 'bad owner /', 'acme\n', ''].map((value) => [
        value,
        formFieldValueError(field, value),
      ]),
    ),
  ).toEqual({
    'acme-inc': null,
    'bad owner /': 'Enter a value that matches the pattern ^[A-Za-z0-9_-]+$(?![\\s\\S]).',
    'acme\n': 'Enter a value that matches the pattern ^[A-Za-z0-9_-]+$(?![\\s\\S]).',
    '': null,
  });
});
