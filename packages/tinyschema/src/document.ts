import type { SchemaValidator } from './validation/cfworker.ts';
import type { JSONSchemaDocument, JSONSchemaDraft } from './json_schema.ts';
import type { Definition, Schema, SchemaBase } from './schema.ts';
import { DefinitionSchema } from './schema.ts';
import { serializeDocument } from './serialize.ts';
import { CFWORKER_SERIALIZE_DRAFT, validatorFromDocument } from './validation/cfworker.ts';

/** Options accepted by {@link ts.document}. */
export interface DocumentOptions {
  /** Document identity used as the base URI for cross-document `$ref`s. */
  $id: string;
  /** Default JSON Schema draft used by {@link Document.serialize}. */
  draft?: JSONSchemaDraft;
}

/** Options accepted by {@link Document.serialize}. */
interface DocumentSerializeOptions {
  /** Schema serialized as the document body. Omit for a definitions-only document. */
  root?: Schema;
  /** Overrides {@link DocumentOptions.draft} for this serialization. */
  draft?: JSONSchemaDraft;
}

/** Serialized JSON Schema and the documents it references. */
interface SerializedDocument {
  doc: JSONSchemaDocument;
  dependencies: Set<Document>;
}

/** A JSON Schema document with an identity and named definitions. */
export class Document {
  readonly $id: string;
  private readonly draft?: JSONSchemaDraft;
  private readonly ownedDefs: DefinitionSchema[] = [];

  constructor(options: DocumentOptions) {
    this.$id = options.$id;
    this.draft = options.draft;
  }

  /** Adds a named definition. Ownership is assigned when this method is called. */
  def<T>(name: string, schema: Schema<T>): Definition<T> {
    const def = new DefinitionSchema<T>(name, schema as SchemaBase<T>, this);
    this.ownedDefs.push(def);
    return def;
  }

  /** Serializes this document and its owned definitions as JSON Schema. */
  serialize(options?: DocumentSerializeOptions): JSONSchemaDocument {
    return this.serializeWithDependencies(options).doc;
  }

  /** Returns the serialized document and its cross-document dependencies. */
  serializeWithDependencies(options?: DocumentSerializeOptions): SerializedDocument {
    // Include every owned definition, even when the document has no root schema.
    return serializeDocument({
      entryPoints: this.ownedDefs,
      body: options?.root,
      $id: this.$id,
      draft: options?.draft ?? this.draft,
      currentDoc: this,
    });
  }

  /** Builds a validator and registers every transitively referenced document. */
  toValidator(options?: { root?: Schema }): SchemaValidator {
    const { doc, dependencies } = this.serializeWithDependencies({
      ...options,
      draft: CFWORKER_SERIALIZE_DRAFT,
    });
    const validator = validatorFromDocument(doc);

    // Serialize each dependency to discover its dependencies.
    const registered = new Set<string>([this.$id]);
    const queue = [...dependencies];
    while (queue.length > 0) {
      const dependency = queue.shift()!;
      if (registered.has(dependency.$id)) {
        continue;
      }
      registered.add(dependency.$id);
      const serialized = dependency.serializeWithDependencies({ draft: CFWORKER_SERIALIZE_DRAFT });
      validator.addSchema(serialized.doc, dependency.$id);
      for (const transitive of serialized.dependencies) {
        if (!registered.has(transitive.$id)) {
          queue.push(transitive);
        }
      }
    }

    return validator;
  }
}
