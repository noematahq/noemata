export type ViewResolutionErrorKind =
  | { kind: 'cyclic_frame'; frame: string; path: string[] }
  | { kind: 'failed_import'; frame: string; message: string }
  | { kind: 'unknown_imported_table'; frame: string; table: string }
  | { kind: 'unknown_parameter'; table: string; name: string }
  | { kind: 'params_without_base'; table: string }
  | { kind: 'abstract_table'; table: string; parameters: string[] }
  | { kind: 'redefined_scalar'; table: string; name: string }
  | { kind: 'shadowed_column'; table: string; name: string }
  | { kind: 'unparsed_sql'; table: string; field: string; message: string }
  | { kind: 'untagged_scalar'; name: string }
  | { kind: 'malformed_definition'; pointer: string }
  | { kind: 'duplicate_table'; table: string; paths: [string, string] }
  | { kind: 'duplicate_inline_view'; name: string; refs: [string, string] }
  | { kind: 'duplicate_table_declaration'; name: string; refs: [string, string] }
  | { kind: 'incomplete_timeseries'; table: string; missing: string[] }
  | { kind: 'unknown_extend_target'; alias: string; target: string }
  | { kind: 'alias_in_tagged_from'; alias: string; target: string; position: 'root' | 'join' }
  | { kind: 'cyclic_derived_table'; alias: string; path: string[] };

export class ViewResolutionError extends Error {
  readonly detail: ViewResolutionErrorKind;
  #pointer: string | undefined;

  constructor(detail: ViewResolutionErrorKind, options?: { cause?: unknown }) {
    super(formatMessage(detail), options);
    this.name = 'ViewResolutionError';
    this.detail = detail;
  }

  static is(error: unknown): error is ViewResolutionError {
    return error instanceof ViewResolutionError;
  }

  /**
   * The JSON pointer of the view entry the error applies to, in the document
   * whose view was being built. `resolveViewNode` sets it when the error leaves the
   * entry it was building, so an error raised below `resolveViewNode` has none yet.
   */
  get pointer(): string | undefined {
    return this.#pointer;
  }

  /** Records `pointer` as the entry the error applies to, unless one is recorded. */
  at(pointer: string): this {
    this.#pointer ??= pointer;
    return this;
  }
}

function formatMessage(detail: ViewResolutionErrorKind): string {
  switch (detail.kind) {
    case 'cyclic_frame':
      return `Cyclic frame reference for "${detail.frame}" via ${detail.path.join(' -> ')}`;
    case 'failed_import':
      return `Imported view "${detail.frame}" does not build: ${detail.message}`;
    case 'unknown_imported_table':
      return `Frame "${detail.frame}" does not export table "${detail.table}"`;
    case 'unknown_parameter':
      return (
        `Table "${detail.table}" binds parameter "${detail.name}", which the table it derives ` +
        `from does not declare`
      );
    case 'params_without_base':
      return (
        `Table "${detail.table}" binds parameters, but its \`from\` names no ` +
        `\`parameterized_table\` of this view`
      );
    case 'abstract_table':
      return (
        `Table "${detail.table}" is abstract: a derived table must bind ` +
        `${detail.parameters.map((name) => `"${name}"`).join(', ')} before it can be read`
      );
    case 'redefined_scalar':
      return (
        `Table "${detail.table}" defines scalar "${detail.name}", which the table it derives ` +
        `from already defines. A derived table adds scalars and never redefines one.`
      );
    case 'shadowed_column':
      return (
        `Table "${detail.table}" defines scalar "${detail.name}", which its base chain reads ` +
        `as a column. ClickHouse would bind that read to the new definition; ` +
        `give the scalar another name.`
      );
    case 'unparsed_sql':
      return `Table "${detail.table}": \`${detail.field}\` does not parse: ${detail.message}`;
    case 'untagged_scalar':
      return (
        `Scalar "${detail.name}" is an object with no kind. A \`with\` entry is a bare SQL ` +
        `string, \`{ "value": { "expression": … } }\`, or a measure ` +
        `(\`{ "counter" | "level" | "rate": … }\`).`
      );
    case 'malformed_definition':
      return (
        `The view definition has no well-formed value at ${detail.pointer}. ` +
        `The schema errors of the frame describe the expected form.`
      );
    case 'duplicate_table':
      return (
        `Table "${detail.table}" comes from both ${detail.paths[0]} and ${detail.paths[1]}. ` +
        `Each name in a view comes from one import or one local table. Remove the name from ` +
        `an import's \`tables\`, take it under another name with a \`tables\` map entry, or ` +
        `rename the local table.`
      );
    case 'duplicate_inline_view':
      return (
        `Inline view "${detail.name}" is enabled in both ${detail.refs[0]} and ${detail.refs[1]}. ` +
        `A frame enables one inline view per name; disable the other entry.`
      );
    case 'duplicate_table_declaration':
      return (
        `The name "${detail.name}" is enabled in both ${detail.refs[0]} and ${detail.refs[1]}. ` +
        `A frame enables one \`table\` or \`inline_view\` entry per name; disable the other entry.`
      );
    case 'unknown_extend_target':
      return (
        `Timeseries table "${detail.alias}" extends "${detail.target}", which this view does not ` +
        `define. \`{ "extend": … }\` names another table in the view; use a plain ` +
        `\`"from": "${detail.target}"\` to read a physical table of that name.`
      );
    case 'incomplete_timeseries':
      return (
        `Timeseries table "${detail.table}" resolves no ${detail.missing.join(' and no ')}. ` +
        `Declare ${detail.missing.length === 1 ? 'it' : 'them'} on the table, or derive it ` +
        `(\`"from": "<sibling alias>"\`) from one that does.`
      );
    case 'cyclic_derived_table':
      return `Cyclic view table derivation for "${detail.alias}" via ${detail.path.join(' -> ')}`;
    case 'alias_in_tagged_from':
      return detail.position === 'root'
        ? `Table "${detail.alias}" uses view alias "${detail.target}" as the root of a ` +
            `tagged \`from\`, but a level down to it projects columns with \`select\` or ` +
            `\`group_by\`. Remove the projection or use a physical table.`
        : `Table "${detail.alias}" uses view alias "${detail.target}" outside the root of a ` +
            `tagged \`from\`. Join targets, nested levels, and CTEs must name physical tables.`;
  }
}
