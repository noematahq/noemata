/** Base class for connector entry errors. */
export abstract class ConnectorEntryError extends Error {
  readonly path: string;
  /** Entry key in the connectors file. */
  readonly connector: string;
  readonly pointer: string;

  constructor(
    path: string,
    connector: string,
    pointer: string,
    reason: string,
    options?: ErrorOptions,
  ) {
    super(`Connector "${connector}" in "${path}" (${pointer}): ${reason}`, options);
    this.path = path;
    this.connector = connector;
    this.pointer = pointer;
  }

  static is(error: unknown): error is ConnectorEntryError {
    return error instanceof ConnectorEntryError;
  }
}

/** A connector entry whose template is missing or invalid, or whose parameters do not match it. */
export class ConnectorTemplateError extends ConnectorEntryError {
  constructor(
    path: string,
    connector: string,
    pointer: string,
    reason: string,
    options?: ErrorOptions,
  ) {
    super(path, connector, pointer, reason, options);
    this.name = 'ConnectorTemplateError';
  }

  static is(error: unknown): error is ConnectorTemplateError {
    return error instanceof ConnectorTemplateError;
  }
}

/** Duplicate connector entry. */
export class DuplicateConnectorError extends ConnectorEntryError {
  constructor(path: string, connector: string) {
    super(path, connector, `/connectors/${connector}`, 'declared more than once.');
    this.name = 'DuplicateConnectorError';
  }

  static is(error: unknown): error is DuplicateConnectorError {
    return error instanceof DuplicateConnectorError;
  }
}

/** A workflow or expression names a connector that does not resolve. */
export class ConnectorReferenceError extends Error {
  readonly ref: string;

  constructor(ref: string, reason: string, options?: ErrorOptions) {
    super(`Connector "${ref}": ${reason}`, options);
    this.name = 'ConnectorReferenceError';
    this.ref = ref;
  }

  static is(error: unknown): error is ConnectorReferenceError {
    return error instanceof ConnectorReferenceError;
  }
}

/** The reason a call to a disabled connector fails, for validation and execution alike. */
export const DISABLED_CONNECTOR_REASON = 'is disabled. Enable it, or remove the call.';
