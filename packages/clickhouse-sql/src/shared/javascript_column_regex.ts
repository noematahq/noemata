/**
 * RE2 partial matching through JavaScript for printable ASCII names and a
 * shared syntax subset: literals, classes, anchors, groups, and alternation.
 * Repetitions and special groups decline. Pattern length and alternative-path
 * limits bound JavaScript backtracking. Unknown syntax or input returns undefined.
 */
export function javascriptColumnRegex(pattern: string, name: string): boolean | undefined {
  return javascriptColumnMatcher(pattern)?.(name);
}

/**
 * The matcher of {@link javascriptColumnRegex} for `pattern`, which tests
 * each name against one compiled expression; `undefined` for a pattern
 * outside the shared syntax subset.
 */
export function javascriptColumnMatcher(
  pattern: string,
): ((name: string) => boolean | undefined) | undefined {
  const regex = compatiblePattern(pattern);
  return regex === undefined
    ? undefined
    : (name) => (name.length > 1024 || !/^[\x20-\x7e]*$/.test(name) ? undefined : regex.test(name));
}

function compatiblePattern(pattern: string): RegExp | undefined {
  if (pattern.length > 1024 || !/^[\x20-\x7e]*$/.test(pattern)) {
    return undefined;
  }
  const groups = [{ alternatives: 0, paths: 1 }];
  let inClass = false;
  let classItems = 0;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === '\\') {
      const escaped = pattern[++i];
      if (escaped === undefined || !'dDsSwWnrtf\\^$.*+?()[]{}|/-'.includes(escaped)) {
        return undefined;
      }
      classItems++;
      continue;
    }
    if (inClass) {
      if (char === '[') {
        return undefined;
      }
      if (char === ']') {
        if (classItems === 0) {
          return undefined;
        }
        inClass = false;
      } else if (char !== '^' || classItems !== 0) {
        classItems++;
      }
      continue;
    }
    if (char === '[') {
      inClass = true;
      classItems = 0;
      continue;
    }
    if ('*+?{}'.includes(char)) {
      return undefined;
    }
    if (char === '(') {
      if (pattern[i + 1] === '?') {
        if (pattern[i + 2] !== ':') {
          return undefined;
        }
        i += 2;
      }
      groups.push({ alternatives: 0, paths: 1 });
    } else if (char === ')') {
      const group = groups.pop();
      if (group === undefined || groups.length === 0) {
        return undefined;
      }
      groups.at(-1)!.paths *= group.alternatives + group.paths;
    } else if (char === '|') {
      const group = groups.at(-1)!;
      group.alternatives += group.paths;
      group.paths = 1;
    }
    const group = groups.at(-1)!;
    if (group.alternatives + group.paths > 64) {
      return undefined;
    }
  }
  if (inClass || groups.length !== 1) {
    return undefined;
  }
  try {
    return new RegExp(pattern, 'u');
  } catch (error) {
    if (error instanceof SyntaxError) {
      return undefined;
    }
    throw error;
  }
}
