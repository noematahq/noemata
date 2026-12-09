import escapeRegExp from 'lodash-es/escapeRegExp.js';
import { PathPatternError } from './path_pattern_errors.ts';

/**
 * Compiles supported file-store globs to regular-expression source accepted by
 * JavaScript `RegExp` and ClickHouse RE2. `*` matches within one path segment,
 * `**` spans segments, and `?` matches one non-slash character. Braces are
 * literal; brace expansion, character classes, groups, extglobs, POSIX classes,
 * and backslash escapes are unsupported. A leading `!` is handled by
 * {@link splitPatternList}. Dotfiles match wildcards, as with
 * `picomatch(pattern, { dot: true })` on normalized file-store paths.
 */
export interface CompiledPathPattern {
  /**
   * Regular-expression source for the pattern, _without_ anchors so callers can
   * combine several with `|`. Valid under both `RegExp` and RE2.
   */
  readonly source: string;
  /**
   * The literal leading run before the first wildcard, without a trailing `/`.
   * Every matching path starts with this prefix. Empty when the pattern starts
   * with a wildcard.
   */
  readonly literalPrefix: string;
  /**
   * The literal trailing run after the last wildcard, without a leading `/`.
   * Every matching path ends with this suffix. Empty when the pattern ends
   * with a wildcard.
   */
  readonly literalSuffix: string;
  /** True when the pattern contains no wildcards — an exact path. */
  readonly isLiteral: boolean;
  /** The resolved literal path when {@link isLiteral}, otherwise `''`. */
  readonly literal: string;
  /** True when the pattern matches every path (a bare globstar), so it adds no constraint. */
  readonly matchesEverything: boolean;
}

/** Unsupported characters: class/group/extglob openers and backslash escapes. `{`/`}` are literal. */
const FORBIDDEN_CHARS = new Set(['[', ']', '(', ')', '\\']);

/** Rejects a comma inside braces because brace expansion is unsupported. */
function assertNoBraceExpansion(pattern: string): void {
  let open = false;
  for (const char of pattern) {
    if (char === '{') {
      open = true;
    } else if (char === '}') {
      open = false;
    } else if (char === ',' && open) {
      throw new PathPatternError(
        pattern,
        'brace expansion is unsupported; "{" and "}" match literally, so a comma inside braces is ambiguous — use "*" to span alternatives',
      );
    }
  }
}

/** Compile a single path segment (no `/`): a run of `*` → `[^/]*`, `?` → `[^/]`. */
function compileSegment(segment: string): string {
  let source = '';
  let i = 0;
  while (i < segment.length) {
    const char = segment[i];
    if (char === '*') {
      while (segment[i] === '*') {
        i += 1;
      }
      source += '[^/]*';
      continue;
    }
    if (char === '?') {
      source += '[^/]';
      i += 1;
      continue;
    }
    source += escapeRegExp(char);
    i += 1;
  }
  return source;
}

/** Drop a globstar segment that immediately follows another globstar. */
function collapseGlobstars(segments: string[]): string[] {
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === '**' && out[out.length - 1] === '**') {
      continue;
    }
    out.push(segment);
  }
  return out;
}

/** The literal leading run before the first wildcard, trailing `/` stripped. */
function computeLiteralPrefix(pattern: string): string {
  const wildcard = pattern.search(/[*?]/);
  const prefix = wildcard === -1 ? pattern : pattern.slice(0, wildcard);
  return prefix.replace(/\/+$/, '');
}

/** The literal trailing run after the last wildcard, leading `/` stripped. */
function computeLiteralSuffix(pattern: string): string {
  let last = -1;
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern[i] === '*' || pattern[i] === '?') {
      last = i;
    }
  }
  const suffix = last === -1 ? pattern : pattern.slice(last + 1);
  return suffix.replace(/^\/+/, '');
}

/**
 * Compile a single positive pattern (no leading `!`) into a
 * {@link CompiledPathPattern}, validating it against the supported subset.
 */
export function compilePathPattern(pattern: string): CompiledPathPattern {
  if (pattern === '') {
    throw new PathPatternError(pattern, 'pattern must be a non-empty string');
  }
  if (pattern.startsWith('!')) {
    throw new PathPatternError(
      pattern,
      'unexpected leading "!"; negation is handled by the matcher, not a single pattern',
    );
  }
  const forbidden = [...pattern].find((char) => FORBIDDEN_CHARS.has(char));
  if (forbidden !== undefined) {
    throw new PathPatternError(
      pattern,
      `character classes, groups, extglobs and "\\" escapes are unsupported (found "${forbidden}")`,
    );
  }
  assertNoBraceExpansion(pattern);

  const segments = collapseGlobstars(pattern.split('/'));

  let source = '';
  let pendingSeparator = false;

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const isFirst = i === 0;
    const isLast = i === segments.length - 1;

    if (segment === '**') {
      if (isFirst && isLast) {
        source += '.*';
      } else if (isLast) {
        // Trailing `/**`. picomatch lets it match the bare prefix (no trailing
        // slash) only when the preceding segment is a literal; after a wildcard
        // segment the separator is required (`*/**` excludes single-segment
        // paths, while `dir/**` matches the bare `dir`).
        source += /[*?]/.test(segments[i - 1]) ? '/.*' : '(?:/.*)?';
      } else {
        // Leading or middle `**/`: zero or more directories, absorbing the
        // following separator into the optional group.
        if (!isFirst) {
          source += '/';
        }
        source += '(?:.*/)?';
      }
      pendingSeparator = false;
      continue;
    }

    if (!isFirst && pendingSeparator) {
      source += '/';
    }
    source += compileSegment(segment);
    pendingSeparator = true;
  }

  const isLiteral = !/[*?]/.test(pattern);
  return {
    source,
    literalPrefix: computeLiteralPrefix(pattern),
    literalSuffix: computeLiteralSuffix(pattern),
    isLiteral,
    literal: isLiteral ? pattern : '',
    matchesEverything: source === '.*' || source === '(?:.*/)?[^/]*',
  };
}

/**
 * Validate that a pattern (optionally `!`-negated) is within the supported
 * subset, throwing {@link PathPatternError} otherwise.
 */
export function assertSupportedPathPattern(pattern: string): void {
  compilePathPattern(pattern.startsWith('!') ? pattern.slice(1) : pattern);
}

/**
 * Split a find/subscribe option set into positive patterns and negations:
 * `!`-prefixed patterns (sans the `!`) and every `exclude` entry are negations.
 * The single source of truth for the negation convention, shared by the
 * in-memory matcher and the ClickHouse SQL filter.
 */
export function splitPatternList(options: { patterns?: string[]; exclude?: string[] }): {
  positive: string[];
  negated: string[];
} {
  const patterns = options.patterns ?? [];
  return {
    positive: patterns.filter((pattern) => !pattern.startsWith('!')),
    negated: [
      ...patterns.filter((pattern) => pattern.startsWith('!')).map((pattern) => pattern.slice(1)),
      ...(options.exclude ?? []),
    ],
  };
}

/**
 * Returns a directory containing every path matched by the positive patterns.
 * Returns `''` when the patterns provide no narrower directory. The patterns
 * must be valid according to {@link compilePathPattern}.
 */
export function patternEnumerationRoot(options: {
  patterns?: string[];
  exclude?: string[];
}): string {
  const { positive } = splitPatternList(options);
  if (positive.length === 0) {
    return '';
  }
  let common: string[] | null = null;
  for (const pattern of positive) {
    const dir = enumerationDirSegments(pattern);
    common = common === null ? dir : commonLeadingSegments(common, dir);
    if (common.length === 0) {
      return '';
    }
  }
  return (common ?? []).join('/');
}

function enumerationDirSegments(pattern: string): string[] {
  const segments = pattern.split('/');
  const dir: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.includes('*') || segment.includes('?')) {
      if (segment === '**' && i === segments.length - 1) {
        dir.pop();
      }
      return dir;
    }
    if (i === segments.length - 1) {
      return dir;
    }
    dir.push(segment);
  }
  return dir;
}

function commonLeadingSegments(a: string[], b: string[]): string[] {
  const common: string[] = [];
  for (let i = 0; i < Math.min(a.length, b.length) && a[i] === b[i]; i++) {
    common.push(a[i]);
  }
  return common;
}

/** Build one anchored `RegExp` matching the union of `patterns`, or `null` for none. */
function compileUnion(patterns: string[]): RegExp | null {
  if (patterns.length === 0) {
    return null;
  }
  const sources = patterns.map((pattern) => `(?:${compilePathPattern(pattern).source})`);
  return new RegExp(`^(?:${sources.join('|')})$`);
}

/**
 * Build a path matcher mirroring `find`/`subscribe` semantics: `!`-prefixed
 * patterns and every `exclude` entry are negations; an empty or absent positive
 * list matches everything.
 */
export function createPathMatcher(options: {
  patterns?: string[];
  exclude?: string[];
}): (path: string) => boolean {
  const match = createMultiPathMatcher(options);
  return (path) => match([path]);
}

/**
 * Like {@link createPathMatcher}, but tests each pattern against several
 * representations of the same item at once — e.g. a frame's route and its
 * on-disk path. A positive pattern includes when it matches **any**
 * representation; a negation excludes when it matches **any** representation. An
 * empty or absent positive list still matches everything.
 */
export function createMultiPathMatcher(options: {
  patterns?: string[];
  exclude?: string[];
}): (candidates: readonly string[]) => boolean {
  const { positive, negated } = splitPatternList(options);
  const isPositive = compileUnion(positive);
  const isNegative = compileUnion(negated);

  return (candidates) => {
    if (isPositive && !candidates.some((candidate) => isPositive.test(candidate))) {
      return false;
    }
    if (isNegative && candidates.some((candidate) => isNegative.test(candidate))) {
      return false;
    }
    return true;
  };
}

/**
 * A pattern with at most a leading and a trailing globstar: the segments in
 * between match consecutive path segments. `null` for a pattern with a
 * globstar elsewhere, whose matches this module does not reason about.
 */
interface PatternShape {
  /** Whether any number of segments may precede the run. */
  lead: boolean;
  segments: string[];
  /**
   * The required path segments after the run: `none`, any number, or at least
   * one. A trailing globstar allows any number after a literal segment and at
   * least one after a wildcard segment, matching {@link compilePathPattern}.
   */
  tail: PatternTail;
}

type PatternTail = 'none' | 'any' | 'some';

function shapeOf(pattern: string): PatternShape | null {
  const segments = collapseGlobstars(pattern.split('/'));
  const lead = segments[0] === '**';
  if (lead) {
    segments.shift();
  }
  let tail: PatternTail = 'none';
  if (segments.length > 0 && segments[segments.length - 1] === '**') {
    segments.pop();
    tail = segments.length > 0 && isGlob(segments[segments.length - 1]!) ? 'some' : 'any';
  }
  if (segments.includes('**')) {
    return null;
  }
  // `**` and `**/*` match every path. An empty run lets `patternCovers` align
  // them with any run of another pattern.
  if (lead && segments.length === 0) {
    return { lead, segments, tail: 'any' };
  }
  if (lead && tail === 'none' && segments.length === 1 && /^\*+$/.test(segments[0]!)) {
    return { lead, segments: [], tail: 'some' };
  }
  return { lead, segments, tail };
}

/** Returns the minimum path length when `tail` follows a run of `end` segments. */
function minimumLength(end: number, tail: PatternTail): number {
  return tail === 'some' ? end + 1 : end;
}

const isGlob = (segment: string): boolean => /[*?]/.test(segment);

/** Whether some path segment matches both `a` and `b`. Two globs may always share one. */
function segmentsMayMatch(a: string, b: string): boolean {
  if (!isGlob(a) && !isGlob(b)) {
    return a === b;
  }
  if (isGlob(a) && isGlob(b)) {
    return true;
  }
  const [glob, literal] = isGlob(a) ? [a, b] : [b, a];
  return new RegExp(`^${compileSegment(glob)}$`).test(literal);
}

/** Whether every path segment `pattern` matches also matches `cover`. */
function segmentCovers(cover: string, pattern: string): boolean {
  if (cover === pattern) {
    return true;
  }
  if (!isGlob(cover)) {
    return cover === pattern;
  }
  if (!isGlob(pattern)) {
    return new RegExp(`^${compileSegment(cover)}$`).test(pattern);
  }
  return /^\*+$/.test(cover);
}

/**
 * Whether some path matches both patterns. Answers `true` for any pair this
 * module cannot decide, so a `false` is certain: the two match no path in
 * common. Used to skip listing a layer whose files a working directory's
 * scope can never select.
 */
export function patternsMayIntersect(a: string, b: string): boolean {
  const shapeA = shapeOf(a);
  const shapeB = shapeOf(b);
  if (shapeA === null || shapeB === null) {
    return true;
  }
  // Check every alignment allowed by leading globstars. The path length must
  // satisfy both tails and any exact end position.
  const span = shapeA.segments.length + shapeB.segments.length;
  for (let offsetA = 0; offsetA <= (shapeA.lead ? span : 0); offsetA += 1) {
    for (let offsetB = 0; offsetB <= (shapeB.lead ? span : 0); offsetB += 1) {
      const endA = offsetA + shapeA.segments.length;
      const endB = offsetB + shapeB.segments.length;
      const length = Math.max(minimumLength(endA, shapeA.tail), minimumLength(endB, shapeB.tail));
      if ((shapeA.tail === 'none' && length > endA) || (shapeB.tail === 'none' && length > endB)) {
        continue;
      }
      let aligned = true;
      for (let i = Math.max(offsetA, offsetB); i < Math.min(endA, endB); i += 1) {
        if (!segmentsMayMatch(shapeA.segments[i - offsetA]!, shapeB.segments[i - offsetB]!)) {
          aligned = false;
          break;
        }
      }
      if (aligned) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Whether every path `pattern` matches also matches `cover`. Answers `false`
 * for any pair this module cannot decide, so a `true` is certain. Used to tell
 * that a scope's `exclude` removes everything another pattern selects.
 */
export function patternCovers(cover: string, pattern: string): boolean {
  const shapeCover = shapeOf(cover);
  const shapePattern = shapeOf(pattern);
  if (shapeCover === null || shapePattern === null) {
    return false;
  }
  // The cover's run must fit inside the pattern's run because a pattern's
  // globstar can match unknown segments. The remaining pattern segments must
  // satisfy the cover's trailing rule.
  if (shapePattern.lead && !shapeCover.lead) {
    return false;
  }
  const last = shapePattern.segments.length - shapeCover.segments.length;
  for (let offset = 0; offset <= (shapeCover.lead ? last : 0); offset += 1) {
    const end = offset + shapeCover.segments.length;
    if (end > shapePattern.segments.length) {
      break;
    }
    if (!tailCovers(shapeCover.tail, shapePattern.segments.length - end, shapePattern.tail)) {
      continue;
    }
    if (
      shapeCover.segments.every((segment, i) =>
        segmentCovers(segment, shapePattern.segments[offset + i]!),
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether a cover's `tail` accepts every path whose remainder after the
 * cover's run is `fixed` segments followed by the pattern's `tail`.
 */
function tailCovers(cover: PatternTail, fixed: number, tail: PatternTail): boolean {
  switch (cover) {
    case 'any':
      return true;
    case 'some':
      return fixed > 0 || tail === 'some';
    case 'none':
      return fixed === 0 && tail === 'none';
  }
}
