import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  linkTargetsOf,
  PANEL_LINK_BLOCKS,
  STEPS_KEYS,
  VARIANT_PANEL_LINK_BLOCKS,
} from './link_positions.ts';

interface SchemaNode {
  $ref?: string;
  properties?: Record<string, SchemaNode>;
  dependentSchemas?: Record<string, SchemaNode>;
  allOf?: SchemaNode[];
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
}

const schema = JSON.parse(
  readFileSync(new URL('../../../../docs/schema/blocks.json', import.meta.url), 'utf8'),
) as { $defs: Record<string, SchemaNode> };

const LINK_TARGET_REF = '#/$defs/LinkTarget';

/** Whether `node` declares a `link` property that holds a `LinkTarget`. */
function declaresPanelLink(node: SchemaNode, seen: ReadonlySet<string>): boolean {
  if (node.$ref !== undefined) {
    const name = node.$ref.split('/').pop()!;
    return !seen.has(name) && declaresPanelLink(schema.$defs[name]!, new Set([...seen, name]));
  }
  if (
    node.properties?.link !== undefined &&
    JSON.stringify(node.properties.link).includes(LINK_TARGET_REF)
  ) {
    return true;
  }
  return [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])].some((branch) =>
    declaresPanelLink(branch, seen),
  );
}

/** Resolves `node`'s `$ref`, if any. */
function resolve(node: SchemaNode): SchemaNode {
  return node.$ref === undefined ? node : resolve(schema.$defs[node.$ref.split('/').pop()!]!);
}

/**
 * Whether a variant input's arms declare the panel `link`. Each arm's schema
 * holds the arm's props under the arm key.
 */
function armsDeclarePanelLink(node: SchemaNode): boolean {
  const input = resolve(node);
  const armsDeclare = Object.entries(input.dependentSchemas ?? {}).some(([arm, armSchema]) => {
    const props = resolve(armSchema).properties?.[arm];
    return props !== undefined && declaresPanelLink(props, new Set());
  });
  return armsDeclare || (input.allOf ?? []).some(armsDeclarePanelLink);
}

describe('panel link blocks', () => {
  it('match the blocks whose generated schema declares a panel title link', () => {
    const direct: string[] = [];
    const variant: string[] = [];
    for (const def of Object.values(schema.$defs)) {
      const keys = Object.keys(def.properties ?? {});
      const key = keys[0];
      if (keys.length !== 1 || key === undefined || !key.startsWith('@block/')) {
        continue;
      }
      const input = def.properties![key]!;
      if (declaresPanelLink(input, new Set())) {
        direct.push(key);
      } else if (armsDeclarePanelLink(input)) {
        variant.push(key);
      }
    }
    expect({ direct: direct.sort(), variant: variant.sort() }).toEqual({
      direct: [...PANEL_LINK_BLOCKS].sort(),
      variant: [...VARIANT_PANEL_LINK_BLOCKS].sort(),
    });
  });
});

const BLOCK_STEP_REF = '#/$defs/BlockStep';

/** The props of `node`, through `$ref`s and combinators, whose schema holds a `BlockStep`. */
function stepsProps(node: SchemaNode, seen: ReadonlySet<string>): string[] {
  if (node.$ref !== undefined) {
    const name = node.$ref.split('/').pop()!;
    return seen.has(name) ? [] : stepsProps(schema.$defs[name]!, new Set([...seen, name]));
  }
  const own = Object.entries(node.properties ?? {})
    .filter(([, prop]) => JSON.stringify(prop).includes(`"${BLOCK_STEP_REF}"`))
    .map(([key]) => key);
  const branches = [...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? [])];
  return [...own, ...branches.flatMap((branch) => stepsProps(branch, seen))];
}

describe('steps keys', () => {
  it('match the block props whose generated schema holds steps', () => {
    const found: Record<string, string[]> = {};
    for (const def of Object.values(schema.$defs)) {
      const keys = Object.keys(def.properties ?? {});
      const key = keys[0];
      if (keys.length !== 1 || key === undefined || !key.startsWith('@block/')) {
        continue;
      }
      const props = [...new Set(stepsProps(def.properties![key]!, new Set()))];
      if (props.length > 0) {
        found[key] = props;
      }
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(STEPS_KEYS).map(([key, prop]) => [key, [prop]])),
    );
  });
});

describe('linkTargetsOf', () => {
  it('yields the edit links of steps and of completed form steps', () => {
    const edit = { frame_id: '+/manage/workflows/new' };
    const steps = { current: 1, steps: [{ title: 'A', edit }, { title: 'B' }] };
    expect([
      ...linkTargetsOf('@block/steps', steps, '/s'),
      ...linkTargetsOf('@block/form', { completed_steps: [{ title: 'A', edit }] }, '/f'),
    ]).toEqual([
      { pointer: '/s/steps/0/edit', target: edit },
      { pointer: '/f/completed_steps/0/edit', target: edit },
    ]);
  });
});
