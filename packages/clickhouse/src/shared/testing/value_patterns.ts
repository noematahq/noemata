/**
 * Values that make a ClickHouse comparison, `LIKE` pattern, or regular
 * expression hold or fail, for generating test rows.
 */

/** Returns the comparison operator with its operands reversed. */
export const FLIPPED: Readonly<Record<string, string>> = {
  less: 'greater',
  lessOrEquals: 'greaterOrEquals',
  greater: 'less',
  greaterOrEquals: 'lessOrEquals',
};

/** Returns a value that makes `target <name> literal` hold or fail. */
export function comparand(name: string, literal: string, holds: boolean): string {
  if (name === 'equals' || name === 'notEquals') {
    return holds === (name === 'equals') ? literal : `${literal}z`;
  }
  const number = Number(literal);
  // `above` selects the side of the literal; `inclusive` selects whether it can equal the literal.
  const above = name.startsWith('greater') === holds;
  const inclusive = name.endsWith('OrEquals') === holds;
  if (literal === '' || !Number.isFinite(number)) {
    return above ? `${literal}z` : '';
  }
  return String(inclusive ? number : above ? number + 1 : number - 1);
}

/** Returns whether `value <name> literal` holds, using numeric comparison when possible. */
export function compares(name: string, value: string, literal: string): boolean {
  const [a, b] = [Number(value), Number(literal)];
  const numeric = value !== '' && literal !== '' && Number.isFinite(a) && Number.isFinite(b);
  const order = numeric ? Math.sign(a - b) : value < literal ? -1 : value > literal ? 1 : 0;
  switch (name) {
    case 'equals':
      return order === 0;
    case 'notEquals':
      return order !== 0;
    case 'less':
      return order < 0;
    case 'lessOrEquals':
      return order <= 0;
    case 'greater':
      return order > 0;
    default:
      return order >= 0;
  }
}

/** Converts a ClickHouse `LIKE` or `ILIKE` pattern to a regular expression. */
export function likeRegex(pattern: string, insensitive: boolean): RegExp {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i);
    if (c === '\\' && i + 1 < pattern.length) {
      source += escape(pattern.charAt(i + 1));
      i += 1;
    } else {
      source += c === '%' ? '[\\s\\S]*' : c === '_' ? '[\\s\\S]' : escape(c);
    }
  }
  return new RegExp(`^${source}$`, insensitive ? 'i' : '');
}

/** Returns a matching string, using `x` for `%`, `y` for `_`, and escaped characters literally. */
export function likeInstance(pattern: string): string {
  return pattern.replace(
    /\\(.)|%|_/g,
    (match: string, escaped: string | undefined) => escaped ?? (match === '%' ? 'x' : 'y'),
  );
}

/**
 * Returns a string matched by `pattern`, using its first alternative and the
 * fewest repetitions. Returns `undefined` for unsupported syntax or a failed
 * match.
 */
export function regexInstance(pattern: string): string | undefined {
  let position = 0;
  /** Returns the index of `close` at or after `from`, or throws when it is missing. */
  const closing = (close: string, from: number): number => {
    const index = pattern.indexOf(close, from);
    if (index < 0) {
      throw new SyntaxError(`no ${close} in ${pattern}`);
    }
    return index;
  };
  const alternatives = (): string => {
    const first = sequence();
    while (pattern[position] === '|') {
      position += 1;
      sequence();
    }
    return first;
  };
  const sequence = (): string => {
    let out = '';
    let last = '';
    while (position < pattern.length && pattern[position] !== ')' && pattern[position] !== '|') {
      const c = pattern[position]!;
      position += 1;
      if (c === '*' || c === '?' || c === '+' || c === '{') {
        let count = c === '+' ? 1 : 0;
        if (c === '{') {
          const end = closing('}', position);
          count = Number(pattern.slice(position, end).split(',')[0]);
          position = end + 1;
        }
        out = out.slice(0, out.length - last.length) + last.repeat(count);
        last = '';
        continue;
      }
      let atom: string;
      if (c === '^' || c === '$') {
        atom = '';
      } else if (c === '\\') {
        const escaped = pattern[position] ?? '';
        position += 1;
        atom = ESCAPES[escaped] ?? (/[A-Za-z]/.test(escaped) ? 'x' : escaped);
      } else if (c === '.') {
        atom = 'x';
      } else if (c === '[') {
        const end = closing(']', position + 1);
        const body = pattern.slice(position, end);
        position = end + 1;
        atom = body.startsWith('^')
          ? (['x', 'a', '1', '_'].find((candidate) => !body.includes(candidate)) ?? 'x')
          : body.replace(/^\\/, '').charAt(0);
      } else if (c === '(') {
        if (pattern[position] === '?') {
          if (pattern[position + 1] !== ':') {
            throw new SyntaxError(`group flags in ${pattern}`);
          }
          position += 2;
        }
        atom = alternatives();
        position = closing(')', position) + 1;
      } else {
        atom = c;
      }
      out += atom;
      last = atom;
    }
    return out;
  };
  try {
    const instance = alternatives();
    return position >= pattern.length && new RegExp(pattern).test(instance) ? instance : undefined;
  } catch {
    return undefined;
  }
}

const ESCAPES: Readonly<Record<string, string>> = { d: '1', w: 'a', s: ' ' };
