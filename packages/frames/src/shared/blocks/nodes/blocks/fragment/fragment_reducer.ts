import { ELEMENT_FRAGMENT, isBlock } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type {
  BlockFragmentInput,
  FragmentIdentified,
} from '@noemata/frames-schema/blocks/nodes/blocks/fragment/fragment_schema.ts';
import type { NodeResolution } from '../../../runtime/reducer.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import type { AbstractNodeChildren } from '../../../runtime/normalize_children.ts';
import { useDeclaredId } from '../../../runtime/hooks/use_declared_id.ts';
import { extractWithBlock } from '../../../runtime/hooks/use_with_block.ts';

/**
 * Reducer for `@block/fragment`.
 *
 * Three modes:
 * 1. **`{ id }` + a child** — declare the node id, then reduce the child.
 * 2. **`{ key, value }` pair** — wrap in a record.
 * 3. **Passthrough** — single child, array, record, or null.
 *
 * `useDeclaredId` runs on every path (with `undefined` where no id is
 * authored), so the hook order is stable as the input shape changes.
 */
export default {
  reduce(input: BlockFragmentInput): NodeResolution {
    const identified = isIdentified(input);
    useDeclaredId(identified ? input.id : undefined);

    if (identified) {
      const child = extractWithBlock(input);
      return fragmentResult(child ? { [child.type]: child.value } : null);
    }

    if (isKeyedChild(input)) {
      return fragmentResult({ [input.key]: input.value });
    }

    return fragmentResult(input);
  },
};

/**
 * The `{ id, children }` form. A record of children can also carry an `id` key,
 * but its values are blocks — only the identified form has a string there.
 */
function isIdentified(input: BlockFragmentInput): input is FragmentIdentified {
  return (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    'id' in input &&
    typeof input.id === 'string'
  );
}

function isKeyedChild(input: unknown): input is { key: string; value: unknown } {
  return (
    input !== null &&
    typeof input === 'object' &&
    !Array.isArray(input) &&
    'key' in input &&
    typeof (input as Record<string, unknown>).key === 'string' &&
    'value' in input &&
    !isBlock(input)
  );
}

function fragmentResult(
  children: AbstractNodeChildren | BlockFragmentInput | null,
): NodeResolution {
  return elementResult({
    [ELEMENT_FRAGMENT]: { children },
  });
}
