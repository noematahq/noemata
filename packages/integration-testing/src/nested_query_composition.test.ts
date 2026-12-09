import fsp from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { isAnyQueryExpression } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { isTaggedQuery } from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import { QUERY_JOIN_TAGS } from '@noemata/sql/structured_query.ts';
import { INTEGRATIONS_DIR, listPackFrameDirs } from './pack_dirs.ts';

/**
 * Guards the compose-vs-evaluate boundary in the shipped integration packs.
 *
 * A query in another query's `from:` / `with.<name>.cte` / join `from` slot
 * composes as a DB-side sub-query **only** in its tagged (bare-tag) form; a
 * prefixed `@expr/*` query in the same slot is evaluated to a `Table` and
 * re-injected as external data — the materialise-and-resend that overflowed
 * ClickHouse's request limit (413) on the session transcript's deep query
 * chain (#487 follow-up). So no authored pack may leave a prefixed query in a
 * slot where it should compose: every query nested inside another query is
 * tagged. (The outermost query feeding a materialising consumer — a block
 * `from`, `@expr/map`/`@expr/unnest`, a context `extend` — stays `@expr/*`,
 * and never appears in a compose slot; this check ignores it.)
 *
 * Scope: this is a shipped-pack lint over authored `*.frame.json` /
 * `*.templates.json`, checking the query-in-query slots that #487 left
 * un-migrated. It does not police a query directly in a block `from` (that
 * boundary lives in `classifyFrom`; `@block/table` accepts either form) nor
 * user-authored frames outside the packs.
 */

/** Authored files that carry query definitions — the only ones worth scanning. */
function isFrameFile(name: string): boolean {
  return name.endsWith('.frame.json') || name.endsWith('.templates.json');
}

/** A single-key query node — prefixed or tagged — decomposed into its tag and body, else null. */
function queryNodeOf(value: unknown): { tag: string; body: Record<string, unknown> } | null {
  if (!isAnyQueryExpression(value) && !isTaggedQuery(value)) {
    return null;
  }
  const { type, value: body } = fromExternalVariant(value);
  return body !== null && typeof body === 'object' && !Array.isArray(body)
    ? { tag: String(type), body: body as Record<string, unknown> }
    : null;
}

/** The `from` / `with.<name>.cte` / join `from` slots of a query body — where a nested query composes. */
function* composeSlots(body: Record<string, unknown>): Generator<[string, unknown]> {
  if ('from' in body) {
    yield ['from', body.from];
  }
  const withClause = body.with;
  if (withClause !== null && typeof withClause === 'object' && !Array.isArray(withClause)) {
    for (const [name, entry] of Object.entries(withClause)) {
      if (entry !== null && typeof entry === 'object' && 'cte' in entry) {
        yield [`with.${name}.cte`, (entry as { cte: unknown }).cte];
      }
    }
  }
  for (const tag of QUERY_JOIN_TAGS) {
    const target = body[tag];
    if (
      target !== null &&
      typeof target === 'object' &&
      !Array.isArray(target) &&
      'from' in target
    ) {
      yield [`${tag}.from`, (target as { from: unknown }).from];
    }
  }
}

/** Record every prefixed `@expr/*` query found in a compose slot, via a full-tree walk. */
function collectViolations(node: unknown, nodePath: string, file: string, out: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, index) => collectViolations(item, `${nodePath}[${index}]`, file, out));
    return;
  }
  if (node === null || typeof node !== 'object') {
    return;
  }
  const query = queryNodeOf(node);
  if (query) {
    for (const [slot, slotValue] of composeSlots(query.body)) {
      if (isAnyQueryExpression(slotValue)) {
        out.push(`${file} → ${nodePath}.${query.tag}.${slot}`);
      }
    }
  }
  for (const [key, value] of Object.entries(node)) {
    collectViolations(value, `${nodePath}.${key}`, file, out);
  }
}

/** Every authored `*.frame.json` / `*.templates.json` under `dir`, recursively. */
async function findFrameFiles(dir: string): Promise<string[]> {
  const entries = await fsp.readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && isFrameFile(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

describe('shipped integration frames compose nested queries', () => {
  it("leaves no prefixed @expr/* query in another query's from / cte / join slot", async () => {
    const files = (
      await Promise.all(Object.values(listPackFrameDirs()).map((dir) => findFrameFiles(dir)))
    )
      .flat()
      .sort();
    // Fail loudly rather than pass vacuously if the scan ever resolves to nothing.
    expect(files.length).toBeGreaterThan(0);

    const parsed = await Promise.all(
      files.map(async (file) => {
        const rel = path.relative(INTEGRATIONS_DIR, file);
        try {
          return { rel, json: JSON.parse(await fsp.readFile(file, 'utf8')) as unknown };
        } catch (cause) {
          // An authored frame/template must be strict JSON — surface it, don't skip.
          throw new Error(`${rel} is not valid JSON`, { cause });
        }
      }),
    );

    const violations: string[] = [];
    for (const { rel, json } of parsed) {
      collectViolations(json, '$', rel, violations);
    }

    expect(violations).toEqual([]);
  });
});
