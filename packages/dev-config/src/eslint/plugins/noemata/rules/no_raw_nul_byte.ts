import type { Rule } from 'eslint';

/**
 * The NUL character itself, built rather than written, so this file never
 * carries the raw byte it exists to ban.
 */
const NUL = String.fromCharCode(0);

/**
 * The escape that replaces it. Same string at runtime, but leaves the file
 * greppable.
 */
const NUL_ESCAPE = '\\u0000';

/**
 * A source range that a NUL may sit inside.
 */
interface Ranged {
  range?: [number, number];
}

/**
 * Rule: no-raw-nul-byte
 *
 * A raw NUL (0x00) byte makes `file` report the source as `data`, which makes
 * every binary-skipping search tool — ripgrep, ugrep, `grep -I`, and the grep
 * wrapper Claude Code installs — skip the whole file silently. Symbols defined
 * in it stop existing as far as code search is concerned, with no error and no
 * warning.
 *
 * NUL is the only byte with this effect; ESC and friends grep fine, so they are
 * deliberately not flagged here.
 */
export const noRawNulByteRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    fixable: 'code',
    docs: {
      description: 'Disallow raw NUL (0x00) bytes in source, which hide the file from grep',
    },
    schema: [],
    messages: {
      raw_nul:
        'Raw NUL (0x00) byte makes search tools treat this file as binary and skip it silently. Write the \\u0000 escape instead — it is the same string at runtime.',
    },
  },
  create(context) {
    const { sourceCode } = context;
    const text = sourceCode.getText();

    if (!text.includes(NUL)) {
      return {};
    }

    // Places where `\u0000` is an exact substitute for the raw byte. Anywhere
    // else — JSX text, most notably — the escape would render as six literal
    // characters, so those are reported without a fix.
    const escapable: Array<[number, number]> = [];
    const collect = (node: Ranged): void => {
      if (node.range !== undefined) {
        escapable.push(node.range);
      }
    };

    return {
      Literal(node) {
        if (typeof node.value === 'string' || 'regex' in node) {
          collect(node);
        }
      },
      TemplateElement: collect,
      'Program:exit'(): void {
        for (const comment of sourceCode.getAllComments()) {
          collect(comment);
        }

        for (let index = text.indexOf(NUL); index !== -1; index = text.indexOf(NUL, index + 1)) {
          const at = index;
          const isEscapable = escapable.some(([start, end]) => at >= start && at < end);

          context.report({
            loc: {
              start: sourceCode.getLocFromIndex(at),
              end: sourceCode.getLocFromIndex(at + 1),
            },
            messageId: 'raw_nul',
            fix: isEscapable ? (fixer) => fixer.replaceTextRange([at, at + 1], NUL_ESCAPE) : null,
          });
        }
      },
    };
  },
};
