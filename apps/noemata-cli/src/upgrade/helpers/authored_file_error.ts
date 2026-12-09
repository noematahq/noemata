import type { JSONPath } from 'jsonc-parser';
import { textContents, type File } from '@noemata/cwd/file_system';
import { JSONDocument, escapePointerSegment } from '@noemata/cwd/json';
import { UpgradeError } from '../upgrade_errors.ts';

/** A confirmed migration conflict located in the original authored file. */
export class AuthoredFileError extends UpgradeError {
  readonly file: File;
  readonly nodePath: JSONPath;
  readonly detail: string;

  constructor(file: File, nodePath: JSONPath, detail: string, options?: ErrorOptions) {
    super(`${sourceLocation(file, nodePath)}: ${detail}`, options);
    this.file = file;
    this.nodePath = nodePath;
    this.detail = detail;
  }

  static override is(error: unknown): error is AuthoredFileError {
    return error instanceof AuthoredFileError;
  }

  /** Resolves the location before staged edits changed source positions. */
  atSource(file: File): AuthoredFileError {
    return new AuthoredFileError(file, this.nodePath, this.detail, { cause: this });
  }
}

class SourceDocument extends JSONDocument<unknown> {
  static fromText(text: string): SourceDocument {
    return super._fromText<unknown, SourceDocument>(text);
  }
}

function sourceLocation(file: File, path: JSONPath): string {
  const document = SourceDocument.fromText(textContents(file.contents));
  try {
    const segments = path.map((segment) => escapePointerSegment(String(segment)));
    // Earlier migrations can introduce a field; locate its nearest original ancestor.
    while (true) {
      const pointer = segments.length === 0 ? '' : `/${segments.join('/')}`;
      const location = document.getLocation(pointer);
      if (location !== undefined) {
        return `${file.path}:${location.line}:${location.column}`;
      }
      if (segments.length === 0) {
        return file.path;
      }
      segments.pop();
    }
  } finally {
    document.dispose();
  }
}
