/**
 * Post-process cfworker's flat error list into a much shorter list of
 * "real" issues.
 *
 * cfworker emits one `OutputUnit` per failed keyword. For a schema that
 * uses oneOf/anyOf heavily (e.g. a tagged union over ~40 variants), a
 * single user-visible mistake produces dozens of errors — one per
 * branch the validator explored, plus wrapper errors at every combinator
 * boundary. The raw list is unusable in editor diagnostics: it buries
 * the real issue under "Instance does not match exactly one subschema",
 * "Property X does not match schema", and "Instance does not have
 * required property Y" misses from every off-branch alternative.
 *
 * Strategy:
 *
 * 1. Parse each `OutputUnit` into a tree node keyed by
 *    `keywordLocation` (the path through the schema graph). Wrapper
 *    keywords ($ref, oneOf, allOf, anyOf, properties, items) become
 *    inner nodes; concrete failures (required, type, enum, const, ...)
 *    become leaves carrying a message.
 *
 * 2. Walk the tree post-order. At each `oneOf`/`anyOf` node, reduce the
 *    branches to the one the author meant: the deepest, else the only one
 *    that established its shape, else a single merged message summarising
 *    what the alternatives expected ("Unknown variant" for a tagged union,
 *    "No matching shape" otherwise). See `coalesceBranches`.
 *
 * 3. Drop units emitted at wrapper keywords (oneOf, anyOf, allOf, $ref,
 *    properties, items, dependentSchemas, …). Suppression and rewriting
 *    dispatch on `unit.keyword`, not the English error string, so cfworker
 *    rewordings can't silently regress them. Branch *scoring* (step 2) is the
 *    known seam: `collectLeaves` drops the keyword, so its classifiers match
 *    messages. cfworker is exact-pinned and these tests run against it
 *    end-to-end, so a reword fails loudly on the bump rather than silently.
 *
 * 4. Drop ancestor duplicates: when a deeper issue exists at a strict
 *    prefix of another issue's pointer, drop the shallower one.
 *
 * 5. Dedup identical `(pointer, message)` pairs.
 */

import type { OutputUnit } from '@cfworker/json-schema';

export interface CoalescedIssue {
  pointer: string;
  message: string;
}

interface TreeNode {
  /** Keyword segment from the keywordLocation (e.g. "required", "oneOf/3"). */
  segment: string;
  /** Concrete OutputUnits whose keywordLocation ends exactly at this segment. */
  units: OutputUnit[];
  children: Map<string, TreeNode>;
}

function makeNode(segment: string): TreeNode {
  return { segment, units: [], children: new Map() };
}

function buildTree(errors: readonly OutputUnit[]): TreeNode {
  const root = makeNode('');
  for (const unit of errors) {
    // The `false` boolean schema is the one unit cfworker keys by an *instance*
    // path (`#/select`), so it can't go in a tree keyed by schema location — it
    // would graft a phantom node beside the real ones and stop
    // `enumerateBranches` recognising a combinator. Its diagnostic is carried by
    // the parent unevaluated/additionalProperties unit ("Unexpected property X").
    if (unit.keyword === 'false') {
      continue;
    }
    const path = unit.keywordLocation;
    const stripped = path.startsWith('#') ? path.slice(1) : path;
    const segments = stripped.split('/').filter(Boolean);
    let cursor = root;
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      // Group `oneOf`/`anyOf`/`allOf` together with the next index so a
      // branch becomes a single node `oneOf/3`. A bare combinator keyword
      // (the wrapper "0 matches" message) attaches to the parent so it
      // doesn't disturb branch enumeration.
      if (seg === 'oneOf' || seg === 'anyOf' || seg === 'allOf') {
        if (i + 1 >= segments.length) {
          break;
        }
        const key = `${seg}/${segments[i + 1]}`;
        let next = cursor.children.get(key);
        if (!next) {
          next = makeNode(key);
          cursor.children.set(key, next);
        }
        cursor = next;
        i++;
        continue;
      }
      let next = cursor.children.get(seg);
      if (!next) {
        next = makeNode(seg);
        cursor.children.set(seg, next);
      }
      cursor = next;
    }
    cursor.units.push(unit);
  }
  return root;
}

/**
 * Combinator/structural keywords whose emitted errors are pure wrappers
 * around a deeper diagnostic. Dispatching on `unit.keyword` (not on the
 * English message text) keeps us robust against cfworker rewordings —
 * the keyword field is the structured, version-stable signal cfworker
 * gives us per `OutputUnit`.
 *
 * Coverage:
 *   - oneOf/anyOf/allOf/not — combinators
 *   - if/then/else — conditional combinators
 *   - properties/patternProperties — per-key wrappers
 *   - items/prefixItems/additionalItems/unevaluatedItems — per-element wrappers
 *   - dependencies/dependentSchemas — per-key dependent wrappers around a nested
 *     subschema (the deeper error is the real diagnostic)
 *   - $ref/$recursiveRef — reference indirection
 *
 * `dependentRequired` is deliberately NOT here: unlike `dependentSchemas`, it
 * has no nested subschema — its unit carries the concrete leaf message
 * (`Instance has "start" but does not have "end".`), so dropping it would leave
 * a co-presence violation with no diagnostic at all.
 */
const WRAPPER_KEYWORDS = new Set([
  'oneOf',
  'anyOf',
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'properties',
  'patternProperties',
  'items',
  'prefixItems',
  'additionalItems',
  'unevaluatedItems',
  'dependencies',
  'dependentSchemas',
  '$ref',
  '$recursiveRef',
]);

/**
 * A co-presence exclusion as `mutuallyExclusive` / `atMostOneOf` emit it:
 * `#/dependentSchemas/<trigger>/properties/<excluded>/not`. Its `not` is the
 * only `not` that wraps nothing — the subschema it negates is unconditional —
 * so it is a leaf, and its keyword location names both halves of the pair.
 */
const EXCLUSION_RE = /\/dependentSchemas\/([^/]+)\/properties\/([^/]+)\/not$/;

const unescapePointer = (segment: string) => segment.replace(/~1/g, '/').replace(/~0/g, '~');

function isWrapperUnit(unit: OutputUnit): boolean {
  if (unit.keyword === 'not' && EXCLUSION_RE.test(unit.keywordLocation)) {
    return false;
  }
  return WRAPPER_KEYWORDS.has(unit.keyword);
}

const PROP_NAME_RE =
  /^Property "(.+)" does not match (?:additional|unevaluated) properties schema\.$/;
const MIN_PROPERTIES_RE = /^Instance does not have at least (\d+) properties\.$/;
const PROPERTY_NAME_RE = /^Property name "(.+)" does not match schema\.$/;

/**
 * Rewrite cfworker's terse keyword-specific messages into something more
 * readable. Dispatch is by `unit.keyword`, so each rewrite scope is
 * narrow and we don't risk over-matching unrelated messages.
 *
 * Covered:
 *   - additionalProperties / unevaluatedProperties → "Unexpected property X"
 *     (matches the user's intent — the property is stray, not "non-matching")
 *   - maxProperties → "Instance has more than N properties." (workaround for
 *     a cfworker bug: it emits the same `at least N` wording as minProperties,
 *     producing a literally wrong diagnostic for `{a:1, b:2}` against
 *     maxProperties: 1)
 *   - not, on an exclusion → names the pair, which "Instance matched the 'not'
 *     schema" does not
 *   - propertyNames → "Property X is not allowed here", which says the key is
 *     rejected rather than that its name "does not match schema"
 */
function rewriteUnit(unit: OutputUnit): string {
  if (unit.keyword === 'not') {
    const m = EXCLUSION_RE.exec(unit.keywordLocation);
    if (m) {
      return `"${unescapePointer(m[2])}" cannot be combined with "${unescapePointer(m[1])}"`;
    }
  }
  if (unit.keyword === 'additionalProperties' || unit.keyword === 'unevaluatedProperties') {
    const m = PROP_NAME_RE.exec(unit.error);
    if (m) {
      return `Unexpected property "${m[1]}"`;
    }
  }
  if (unit.keyword === 'propertyNames') {
    const m = PROPERTY_NAME_RE.exec(unit.error);
    if (m) {
      return `Property "${m[1]}" is not allowed here`;
    }
  }
  if (unit.keyword === 'maxProperties') {
    const m = MIN_PROPERTIES_RE.exec(unit.error);
    if (m) {
      return `Instance has more than ${m[1]} properties.`;
    }
  }
  return unit.error;
}

const REQUIRED_RE = /^Instance does not have required property "(.+)"\.$/;
const UNKNOWN_VARIANT_RE = /^Unknown variant; expected one of: (.*)$/;
const TYPE_RE = /^Instance type "[^"]+" is invalid\. Expected "([^"]+)"\.$/;
// Matches the merged message `coalesceBranches` writes, so an outer combinator
// can fold a nested merge into its own.
const NO_MATCHING_SHAPE_RE = /^No matching shape; expected (.*)\.$/;
const OBJECT_WITH_RE = /^an object with "(.+)"$/;
// Matches `rewriteUnit`'s own output, not cfworker prose.
const UNEXPECTED_PROPERTY_RE = /^Unexpected property "/;

/**
 * Strip the "Unexpected property" issues a branch only emits *because* it
 * already failed for another reason.
 *
 * A closed branch (`allOf([base, options], { unevaluatedProperties: false })`)
 * counts a property as evaluated only if a subschema that **matched** declared
 * it — so a branch that misses its own required key also reports every property
 * it would otherwise have evaluated: `{ select }` against a structured query
 * yields `required "from"` *and* `Unexpected property "select"`, though `select`
 * is valid there. Those follow-ons mask the one miss the branch really means.
 *
 * Returned unchanged when there is nothing else: a branch complaining only
 * about a stray key established its shape, and that key is the real diagnostic.
 */
function withoutFollowOnIssues(issues: CoalescedIssue[]): CoalescedIssue[] {
  const substantive = issues.filter((issue) => !UNEXPECTED_PROPERTY_RE.test(issue.message));
  return substantive.length === 0 ? issues : substantive;
}

/**
 * True when the branch never established its shape — it wanted a different
 * required key, or a different primitive type, right at `pointer`, where the
 * combinator was applied. Such a branch is an alternative the author never
 * reached for.
 */
function hasShapeMiss(issues: CoalescedIssue[], pointer: string): boolean {
  return issues.some(
    (issue) =>
      issue.pointer === pointer &&
      (REQUIRED_RE.test(issue.message) ||
        TYPE_RE.test(issue.message) ||
        NO_MATCHING_SHAPE_RE.test(issue.message)),
  );
}

/**
 * Walk a subtree and return its coalesced issues. The recursion is
 * post-order so a parent `oneOf` sees the *coalesced* result of each
 * branch, not the raw cfworker output. That lets a nested
 * "unknown variant" propagate cleanly: if every branch coalesces to a
 * single synthetic miss, the parent merges them; if one branch
 * coalesces to a real diagnostic, the others are dropped as noise.
 */
function collectLeaves(node: TreeNode): CoalescedIssue[] {
  const branches = enumerateBranches(node);
  if (branches) {
    return coalesceBranches(branches);
  }
  const issues: CoalescedIssue[] = [];
  for (const unit of node.units) {
    if (!isWrapperUnit(unit)) {
      issues.push({
        pointer: stripPrefix(unit.instanceLocation),
        message: rewriteUnit(unit),
      });
    }
  }
  for (const child of node.children.values()) {
    issues.push(...collectLeaves(child));
  }
  return issues;
}

interface Branch {
  index: number;
  node: TreeNode;
}

interface Branches {
  /** Instance pointer the combinator was applied at — shared by every branch. */
  pointer: string;
  branches: Branch[];
}

/**
 * If this node's children are all `oneOf/<n>` / `anyOf/<n>` siblings, treat
 * them as branches of a combinator and return them sorted by index, with the
 * pointer they were all applied at. Otherwise return null.
 */
function enumerateBranches(node: TreeNode): Branches | null {
  const childKeys = [...node.children.keys()];
  if (childKeys.length === 0) {
    return null;
  }
  let kw: 'oneOf' | 'anyOf' | null = null;
  const branches: Branch[] = [];
  for (const key of childKeys) {
    const [head, idx] = key.split('/');
    if ((head === 'oneOf' || head === 'anyOf') && idx !== undefined) {
      if (kw && kw !== head) {
        return null;
      }
      kw = head as 'oneOf' | 'anyOf';
      branches.push({ index: parseInt(idx, 10), node: node.children.get(key)! });
    }
  }
  if (!kw || branches.length === 0 || branches.length !== childKeys.length) {
    return null;
  }
  // A failing combinator always emits its own "no match" unit on this node,
  // and it carries the instance pointer the branches were applied at.
  const wrapper = node.units.find((unit) => unit.keyword === kw);
  if (!wrapper) {
    return null;
  }
  branches.sort((a, b) => a.index - b.index);
  return { pointer: stripPrefix(wrapper.instanceLocation), branches };
}

/**
 * True when the coalesced result of a branch is a single synthetic
 * "unknown variant" issue — the branch failed entirely at the
 * discriminator level after its own internal coalescing.
 */
function isSyntheticVariantMiss(
  issues: CoalescedIssue[],
): { keys: string[]; pointer: string } | null {
  if (issues.length !== 1) {
    return null;
  }
  const m = UNKNOWN_VARIANT_RE.exec(issues[0]!.message);
  if (!m) {
    return null;
  }
  return { keys: m[1]!.split(', '), pointer: issues[0]!.pointer };
}

/**
 * True when the coalesced result is a single shallow "required: <key>"
 * issue at `pointer` — the branch couldn't establish its own shape.
 */
function isSyntheticRequiredMiss(
  issues: CoalescedIssue[],
): { key: string; pointer: string } | null {
  if (issues.length !== 1) {
    return null;
  }
  const m = REQUIRED_RE.exec(issues[0]!.message);
  return m ? { key: m[1]!, pointer: issues[0]!.pointer } : null;
}

/**
 * True when the coalesced result is a single shallow type mismatch
 * at `pointer` — the branch wanted a primitive shape (e.g. "string")
 * that the instance isn't.
 */
function isSyntheticTypeMiss(issues: CoalescedIssue[]): { type: string; pointer: string } | null {
  if (issues.length !== 1) {
    return null;
  }
  const m = TYPE_RE.exec(issues[0]!.message);
  return m ? { type: m[1]!, pointer: issues[0]!.pointer } : null;
}

/**
 * True when the coalesced result is a single "No matching shape" summary at
 * `pointer` — a nested combinator whose every branch missed its shape. The
 * summary is parsed back into the miss keys it lists (types as `<type>`), so
 * the enclosing combinator merges them with its other alternatives instead of
 * reporting the nested summary on its own.
 */
function isSyntheticShapeMiss(
  issues: CoalescedIssue[],
): { keys: string[]; pointer: string } | null {
  if (issues.length !== 1) {
    return null;
  }
  const m = NO_MATCHING_SHAPE_RE.exec(issues[0]!.message);
  if (!m) {
    return null;
  }
  // The message lists `a <type> or <type>` first, then `an object with "<key>"` parts.
  const keys = m[1]!.split(' or ').map((part) => {
    const key = OBJECT_WITH_RE.exec(part);
    if (key) {
      return key[1]!;
    }
    return `<${part.startsWith('a ') ? part.slice(2) : part}>`;
  });
  return { keys, pointer: issues[0]!.pointer };
}

/**
 * Reduce a oneOf/anyOf cluster to the branch the author meant, else to a single
 * message summarising what the alternatives expected. Each step below narrows
 * the field; the last one reports what survives as-is.
 */
function coalesceBranches({ pointer, branches }: Branches): CoalescedIssue[] {
  interface Scored {
    issues: CoalescedIssue[];
    maxDepth: number;
    missKeys: string[] | null;
    missPointer: string | null;
  }

  const scored: Scored[] = [];
  for (const branch of branches) {
    const issues = collectLeaves(branch.node);
    if (issues.length === 0) {
      continue;
    }
    const maxDepth = Math.max(...issues.map((i) => i.pointer.length));
    // Classify on the substantive issues, but keep `issues` intact — a branch
    // that wins outright still reports everything it found.
    const classifiable = withoutFollowOnIssues(issues);
    const variantMiss = isSyntheticVariantMiss(classifiable);
    const requiredMiss = !variantMiss ? isSyntheticRequiredMiss(classifiable) : null;
    const typeMiss = !variantMiss && !requiredMiss ? isSyntheticTypeMiss(classifiable) : null;
    const shapeMiss =
      !variantMiss && !requiredMiss && !typeMiss ? isSyntheticShapeMiss(classifiable) : null;
    const missKeys =
      variantMiss?.keys ??
      (requiredMiss ? [requiredMiss.key] : null) ??
      (typeMiss ? [`<${typeMiss.type}>`] : null) ??
      shapeMiss?.keys ??
      null;
    const missPointer =
      variantMiss?.pointer ??
      requiredMiss?.pointer ??
      typeMiss?.pointer ??
      shapeMiss?.pointer ??
      null;
    scored.push({ issues, maxDepth, missKeys, missPointer });
  }

  if (scored.length === 0) {
    return [];
  }

  // Pick the branch(es) whose diagnostics reach the deepest into the
  // instance. A `oneOf` with N alternatives produces N branch results;
  // the branch that progressed deepest is overwhelmingly the user's
  // intended shape.
  const maxDepth = Math.max(...scored.map((s) => s.maxDepth));
  const winners = scored.filter((s) => s.maxDepth === maxDepth);

  if (winners.length === 1) {
    return winners[0]!.issues;
  }

  // Depth can't separate branches that all fail at `pointer`, the common case
  // for a discriminator-less union of object shapes. There, whether a branch
  // established its shape is the signal depth isn't.
  const established = winners.filter((s) => !hasShapeMiss(s.issues, pointer));
  if (established.length === 1) {
    return established[0]!.issues;
  }

  // Multiple branches reached the same depth. If they're all "miss"
  // diagnostics at the same pointer, merge them into one message. We
  // tease apart three kinds of expectations the union expressed:
  //   - tagged-union keys (`@xxx/yyy`) → preferred when present
  //   - bare `required` keys (e.g. `withBlockSchema`'s `{block: …}` shape)
  //   - type-shape hints stored as `<type>`
  const allMisses =
    winners.every((s) => s.missKeys !== null) &&
    new Set(winners.map((s) => s.missPointer)).size === 1;
  if (allMisses) {
    const rawKeys = [...new Set(winners.flatMap((s) => s.missKeys!))].sort();
    // Summarising a single expectation would say strictly less than the
    // branch's own issues, which name the offending property too.
    if (rawKeys.length > 1) {
      const tagged = rawKeys.filter((k) => /^@[a-z_]+\/[a-z_0-9-]+$/.test(k));
      const types = rawKeys.filter((k) => /^<[a-z]+>$/.test(k)).map((k) => k.slice(1, -1));
      const requiredKeys = rawKeys.filter((k) => !tagged.includes(k) && !/^<[a-z]+>$/.test(k));

      if (tagged.length > 0) {
        return [
          {
            pointer: winners[0]!.missPointer!,
            message: `Unknown variant; expected one of: ${tagged.join(', ')}`,
          },
        ];
      }
      const parts: string[] = [];
      if (types.length > 0) {
        parts.push(`a ${types.join(' or ')}`);
      }
      for (const key of requiredKeys) {
        parts.push(`an object with "${key}"`);
      }
      return [
        {
          pointer: winners[0]!.missPointer!,
          message: `No matching shape; expected ${parts.join(' or ')}.`,
        },
      ];
    }
  }

  return winners.flatMap((s) => s.issues);
}

function stripPrefix(loc: string): string {
  return loc.startsWith('#') ? loc.slice(1) : loc;
}

/**
 * Collapse cfworker's flat `OutputUnit[]` into a short list of
 * `(pointer, message)` pairs suitable for editor diagnostics. Safe
 * to call on any cfworker error list — returns `[]` when the input
 * is empty. See module docstring for the strategy.
 */
export function coalesceSchemaErrors(errors: readonly OutputUnit[]): CoalescedIssue[] {
  const tree = buildTree(errors);
  return dedupAndPrune(collectLeaves(tree));
}

/**
 * Drop entries whose pointer is a strict prefix of some other entry's
 * pointer (the deeper one is more useful); then dedup identical
 * `(pointer, message)` pairs.
 */
function dedupAndPrune(issues: CoalescedIssue[]): CoalescedIssue[] {
  const pointers = new Set(issues.map((i) => i.pointer));
  const filtered = issues.filter((issue) => {
    if (issue.pointer === '') {
      return true;
    }
    for (const other of pointers) {
      if (other !== issue.pointer && other.startsWith(issue.pointer + '/')) {
        return false;
      }
    }
    return true;
  });
  const seen = new Set<string>();
  const out: CoalescedIssue[] = [];
  for (const issue of filtered) {
    const key = `${issue.pointer}::${issue.message}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(issue);
  }
  return out;
}
