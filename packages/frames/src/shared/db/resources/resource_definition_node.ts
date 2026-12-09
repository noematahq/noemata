import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { EvaluatedKindEntry } from '@noemata/frames-schema/db/resources/resource_entry_fields.ts';
import type {
  ResourceEntryDefinition,
  ResourceTemplate,
} from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import { EntryDefinitionNode } from '../../document/entry_definition_node.ts';
import { containsExpression } from './contains_expression.ts';
import { resourceEntryParts } from './declared_resources.ts';

/** An authored resource: an entry of a resources file, or the body of a resource template. */
export type AuthoredResource = ResourceEntryDefinition | ResourceTemplate;

/**
 * One entry of a resources file, or the body of a resource template. A `use`
 * keeps its template ref and params, and a field may hold a resource
 * expression. An entry resolves with the template it uses and the deployment
 * settings (see `resolveResourceEntries`).
 */
export class ResourceDefinitionNode<
  D extends AuthoredResource = AuthoredResource,
> extends EntryDefinitionNode<'resource_definition', D> {
  #holdsExpression: boolean | undefined;
  /** `undefined` until the first read. See {@link parts}. */
  #parts: ReturnType<typeof resourceEntryParts> | null | undefined;

  constructor(name: string, pointer: string, definition: D) {
    super('resource_definition', name, pointer, definition);
  }

  /** Passes the kept parts to `mark`. The definition is authored data. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.#parts);
  }

  override get templateKind() {
    return 'resource' as const;
  }

  /**
   * Whether a field of the definition other than `enabled` holds a resource
   * expression. `resolveResourceEntries` evaluates `enabled` separately.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * result of the first read, which depends on the definition alone. The
   * node owns it.
   */
  get holdsExpression(): boolean {
    this.recordCall('holdsExpression', this.#holdsExpression !== undefined);
    if (this.#holdsExpression === undefined) {
      const { definition } = this.body;
      this.#holdsExpression =
        isExpression(definition) ||
        Object.entries(definition).some(
          ([field, value]) => field !== 'enabled' && containsExpression(value),
        );
    }
    return this.#holdsExpression;
  }

  /**
   * The table, `async` flag and resource of a definition of one kind that
   * holds no resource expression outside `enabled`. `null` for an
   * `inline_view`, a `table`, a `use`, and a definition that holds such an
   * expression, whose fields exist after evaluation.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * result of the first read, which depends on the definition alone. The
   * node owns it.
   */
  get parts(): ReturnType<typeof resourceEntryParts> | null {
    this.recordCall('parts', this.#parts !== undefined);
    if (this.#parts === undefined) {
      const { definition } = this.body;
      this.#parts =
        'use' in definition ||
        'inline_view' in definition ||
        'table' in definition ||
        this.holdsExpression
          ? null
          : // Without an expression, every field of the kind holds its evaluated value.
            resourceEntryParts(definition as EvaluatedKindEntry);
    }
    return this.#parts;
  }
}
