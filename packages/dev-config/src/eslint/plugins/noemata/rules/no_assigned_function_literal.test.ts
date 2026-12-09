import { describe, it } from 'vitest';
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { noAssignedFunctionLiteralRule } from './no_assigned_function_literal.ts';

const ruleTester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
});

describe('no-assigned-function-literal', () => {
  it('allows functions that V8 allocates in the young generation', () => {
    ruleTester.run('no-assigned-function-literal', noAssignedFunctionLiteralRule, {
      valid: [
        { code: `class Zone { private readonly onSettle = (): void => this.settle(); }` },
        { code: `const cleanup = (): void => state.dispose(); slot.cleanup = cleanup;` },
        { code: `const slot = { cleanup: () => state.dispose() };` },
        { code: `slot.cleanup = disposerOf(state);` },
        { code: `slot.cleanup = ready ? () => state.dispose() : undefined;` },
        { code: `let cleanup; cleanup = () => state.dispose();` },
        { code: `worker.addEventListener('message', (event) => receive(event));` },
        { code: `slot.count += 1; slot.state = state;` },
      ],
      invalid: [],
    });
  });

  it('flags a function literal assigned to a property or an element', () => {
    ruleTester.run('no-assigned-function-literal', noAssignedFunctionLiteralRule, {
      valid: [],
      invalid: [
        { code: `slot.cleanup = () => state.dispose();`, errors: [{ messageId: 'assigned' }] },
        {
          code: `class Zone { constructor() { this.onSettle = function () { settle(); }; } }`,
          errors: [{ messageId: 'assigned' }],
        },
        {
          code: `class Reader { #read; get read() { return (this.#read ??= (row) => this.at(row)); } }`,
          errors: [{ messageId: 'assigned' }],
        },
        {
          code: `handlers[name] = async (event) => receive(event);`,
          errors: [{ messageId: 'assigned' }],
        },
        {
          code: `worker.onmessage ||= (event) => receive(event);`,
          errors: [{ messageId: 'assigned' }],
        },
      ],
    });
  });

  it('flags a function literal inside TypeScript wrappers that type stripping removes', () => {
    ruleTester.run('no-assigned-function-literal', noAssignedFunctionLiteralRule, {
      valid: [],
      invalid: [
        {
          code: `engine.query = ((input, options) => inner.query(input, options)) as Engine['query'];`,
          errors: [{ messageId: 'assigned' }],
        },
        {
          code: `slot.cleanup = (() => state.dispose()) satisfies () => void;`,
          errors: [{ messageId: 'assigned' }],
        },
      ],
    });
  });
});
