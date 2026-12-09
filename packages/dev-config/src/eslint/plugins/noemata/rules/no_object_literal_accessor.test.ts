import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noObjectLiteralAccessorRule } from './no_object_literal_accessor.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
});

describe('no-object-literal-accessor', () => {
  it('allows class accessors, methods and data descriptors', () => {
    ruleTester.run('no-object-literal-accessor', noObjectLiteralAccessorRule, {
      valid: [
        { code: `class Plan { get key(): string { return this.#key; } set key(value) {} }` },
        { code: `const plan = { key() { return key; }, read: () => key, get: 1, set };` },
        { code: `Object.defineProperty(target, 'key', { value: 1, enumerable: true });` },
        { code: `Object.defineProperties(target, { key: { value: 1 }, other });` },
        { code: `Object.defineProperty(target, 'key', descriptor);` },
        { code: `registry.defineProperty(target, 'key', { get: () => 1 });` },
        { code: `map.get(key); map.set(key, { get: read });` },
      ],
      invalid: [],
    });
  });

  it('flags a getter or setter in an object literal', () => {
    ruleTester.run('no-object-literal-accessor', noObjectLiteralAccessorRule, {
      valid: [],
      invalid: [
        {
          code: `const plan = { get key() { return key; }, set key(value) { key = value; } };`,
          errors: [
            { messageId: 'literal', data: { name: 'key' } },
            { messageId: 'literal', data: { name: 'key' } },
          ],
        },
        {
          code: `const source = { database: { query: { get [name]() { return text(); } } } };`,
          errors: [{ messageId: 'literal', data: { name: 'name' } }],
        },
      ],
    });
  });

  it('flags an accessor descriptor passed to a call that defines properties', () => {
    ruleTester.run('no-object-literal-accessor', noObjectLiteralAccessorRule, {
      valid: [],
      invalid: [
        {
          code: `Object.defineProperty(target, 'key', { get: () => key, enumerable: true });`,
          errors: [{ messageId: 'descriptor' }],
        },
        {
          code: `Reflect.defineProperty(target, 'key', { set(value) { key = value; } });`,
          errors: [{ messageId: 'descriptor' }],
        },
        {
          code: `Object.defineProperties(target, { a: { get() { return 1; } }, b: { value: 2 } });`,
          errors: [{ messageId: 'descriptor' }],
        },
        {
          code: `Object.create(proto, { a: { get: read } });`,
          errors: [{ messageId: 'descriptor' }],
        },
      ],
    });
  });
});
