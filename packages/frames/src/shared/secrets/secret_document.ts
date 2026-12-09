import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import { SourceDocument } from '../document/source_document.ts';

/** The declaration at one workspace secret path. */
export class SecretDocument extends SourceDocument<SecretDefinition> {
  /** A secret declares a value that no evaluation reads as a query, so the document builds no node. */
  protected override defineQuery(): void {}

  static fromText(text: string | Uint8Array, options: { path: string }): SecretDocument {
    return super.parseSource<SecretDefinition, SecretDocument>(text, null, (document) => {
      document.path = options.path;
    });
  }
}
