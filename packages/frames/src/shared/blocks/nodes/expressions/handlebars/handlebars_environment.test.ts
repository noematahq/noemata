import { describe, expect, it } from 'vitest';
import { templateHandlebars } from './handlebars_environment.ts';

describe('key_of helper', () => {
  it('turns a string into a lowercase key', () => {
    const render = templateHandlebars.compile('{{key_of value}}', { noEscape: true });
    expect(
      ['API error burst!', '  Checkout p95 > 2s ', 'already_a_key', '', 42].map((value) =>
        render({ value }),
      ),
    ).toEqual(['api_error_burst', 'checkout_p95_2s', 'already_a_key', '', '']);
  });
});
