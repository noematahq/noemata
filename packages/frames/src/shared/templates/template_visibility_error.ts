import { isFileOfKind } from '@noemata/frames-store/file_kinds.ts';

/** A reference to templates that are private to another file. */
export class TemplateVisibilityError extends Error {
  constructor(fileId: string) {
    super(
      `Templates in "${fileId}" are private to that file. Move shared templates into a *.templates.json file.`,
    );
    this.name = 'TemplateVisibilityError';
  }

  static is(error: unknown): error is TemplateVisibilityError {
    return error instanceof TemplateVisibilityError;
  }
}

/** Only template libraries may be referenced from another file. */
export function assertTemplateVisibility(fileId: string, caller: string | null): void {
  if (fileId !== caller && !isFileOfKind(fileId, 'templates')) {
    throw new TemplateVisibilityError(fileId);
  }
}
