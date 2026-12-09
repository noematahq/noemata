import type { TemplateKind } from '@noemata/frames-schema/templates/templates_definition.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import { parseTemplateRef } from '../templates/template_ref.ts';

/** The kinds of template that an entry of a file names with `use`. */
export type EntryTemplateKind = Extract<TemplateKind, 'resource' | 'connector' | 'workflow'>;

/** A `use` as an entry authors it: the string shorthand, or a ref with params. */
type AuthoredUse =
  string | { readonly ref: string; readonly params?: Readonly<Record<string, unknown>> };

/** The template that an entry's `use` names, and the params the entry binds. */
export interface TemplateUse {
  /** The normalized ref, `<path>#/<kind>/<name>`. */
  readonly ref: string;
  /** The file that declares the template. */
  readonly fileId: string;
  /** The name of the template in the templates of its kind in {@link fileId}. */
  readonly name: string;
  /** The authored params, or `null` for the string shorthand, which binds none. */
  readonly params: Readonly<Record<string, unknown>> | null;
}

export interface EntryDefinitionBody<D> {
  /** The entry key in its file, or the template name for a template body. */
  readonly name: string;
  /** Pointer of the definition in its document. */
  readonly pointer: string;
  /** The authored value. A `use` holds its template ref and params as authored. */
  readonly definition: D;
}

/**
 * One named entry of a file, or the body of a template of the same kind. The
 * declaring document builds the node when it parses, from that document only.
 * A subclass declares the kind of its templates once, in {@link templateKind}.
 */
export abstract class EntryDefinitionNode<
  K extends string,
  D extends object,
> extends QueryObjectNode<K, EntryDefinitionBody<D>> {
  /** `undefined` until the first read. See {@link use}. */
  #use: TemplateUse | null | undefined;
  #validTemplate: boolean | undefined;

  constructor(kind: K, name: string, pointer: string, definition: D) {
    super(kind, { name, pointer, definition });
  }

  /** The kind of the templates that an entry names and that a template body belongs to. */
  abstract get templateKind(): EntryTemplateKind;

  get name(): string {
    return this.body.name;
  }

  get pointer(): string {
    return this.body.pointer;
  }

  get definition(): D {
    return this.body.definition;
  }

  /**
   * The template that the definition's `use` names and the params it binds,
   * or `null` for a definition without a `use`. Throws a
   * `TemplateParameterError` for a ref that is no template ref of
   * {@link templateKind}.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * result of the first read that parses, which depends on the definition
   * alone. The node owns it.
   */
  get use(): TemplateUse | null {
    this.recordCall('use', this.#use !== undefined);
    if (this.#use === undefined) {
      const use = authoredUse(this.body.definition);
      if (use === undefined) {
        this.#use = null;
      } else if (typeof use === 'string') {
        this.#use = { ...parseTemplateRef(use, this.templateKind), params: null };
      } else {
        this.#use = { ...parseTemplateRef(use.ref, this.templateKind), params: use.params ?? {} };
      }
    }
    return this.#use;
  }

  /**
   * Whether the template that the definition is the body of satisfies the
   * template schema, which `validates` returns.
   *
   * This is a kept value of one entry without a key: the node keeps the
   * first result, and every caller passes the validation of the node's
   * template. The node owns it.
   */
  validTemplate(validates: () => boolean): boolean {
    this.recordCall('validTemplate', this.#validTemplate !== undefined);
    return (this.#validTemplate ??= validates());
  }
}

/**
 * The `use` of `definition`, or `undefined` for a definition without one. A
 * document parses before schema validation, so the value is read as authored.
 */
function authoredUse(definition: object): AuthoredUse | undefined {
  return 'use' in definition ? (definition.use as AuthoredUse) : undefined;
}
