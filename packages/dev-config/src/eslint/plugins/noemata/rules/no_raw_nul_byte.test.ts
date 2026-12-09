import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import { noRawNulByteRule } from './no_raw_nul_byte.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
});

/**
 * Built, never written, so this test file does not carry the byte it asserts on
 * — which would hide it from the very greps the rule protects.
 */
const NUL = String.fromCharCode(0);

describe('no-raw-nul-byte', () => {
  it('allows escaped NULs and NUL-free source', () => {
    ruleTester.run('no-raw-nul-byte', noRawNulByteRule, {
      valid: [
        // The escape is the whole point: same string, still greppable.
        { code: `const key = \`${'${a}'}\\u0000${'${b}'}\`;` },
        { code: `const sep = '\\u0000';` },
        { code: `const sep = '\\x00';` },
        { code: `const x = 1;` },
        // Other control characters do not trigger binary-skipping.
        { code: `const ansi = /\u001b\\[[0-9;]*m/g;` },
      ],
      invalid: [],
    });
  });

  it('flags and fixes a raw NUL in a template literal', () => {
    ruleTester.run('no-raw-nul-byte', noRawNulByteRule, {
      valid: [],
      invalid: [
        {
          code: `const key = \`${'${a}'}${NUL}${'${b}'}\`;`,
          errors: [{ messageId: 'raw_nul' }],
          output: `const key = \`${'${a}'}\\u0000${'${b}'}\`;`,
        },
      ],
    });
  });

  it('flags and fixes a raw NUL in a string literal', () => {
    ruleTester.run('no-raw-nul-byte', noRawNulByteRule, {
      valid: [],
      invalid: [
        {
          code: `const sep = 'a${NUL}b';`,
          errors: [{ messageId: 'raw_nul' }],
          output: `const sep = 'a\\u0000b';`,
        },
      ],
    });
  });

  it('flags every occurrence, not just the first', () => {
    ruleTester.run('no-raw-nul-byte', noRawNulByteRule, {
      valid: [],
      invalid: [
        {
          code: `const key = \`${'${a}'}${NUL}${'${b}'}${NUL}${'${c}'}\`;`,
          errors: [{ messageId: 'raw_nul' }, { messageId: 'raw_nul' }],
          output: `const key = \`${'${a}'}\\u0000${'${b}'}\\u0000${'${c}'}\`;`,
        },
      ],
    });
  });

  it('flags a raw NUL in a comment', () => {
    ruleTester.run('no-raw-nul-byte', noRawNulByteRule, {
      valid: [],
      invalid: [
        {
          code: `// separator: ${NUL}\nconst x = 1;`,
          errors: [{ messageId: 'raw_nul' }],
          output: `// separator: \\u0000\nconst x = 1;`,
        },
      ],
    });
  });
});
