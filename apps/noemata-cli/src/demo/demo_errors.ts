import { getBytesFormatter } from '@noemata/format/format_utils.ts';

const formatBytes = getBytesFormatter({ base: 'binary' });

/** Base class for demo command errors that the CLI prints without a stack trace. */
export class DemoCommandError extends Error {
  static is<T extends DemoCommandError>(
    this: abstract new (...args: never[]) => T,
    error: unknown,
  ): error is T {
    return error instanceof this;
  }
}

/** Docker did not answer on its default socket. */
export class DockerUnavailableError extends DemoCommandError {
  constructor(cause: unknown) {
    super(
      'Docker is not running. `noemata demo` creates a Kubernetes cluster in Docker; start Docker Desktop and run the command again.',
      { cause },
    );
    this.name = 'DockerUnavailableError';
  }
}

/** Docker has less free memory than the selected profile requires. */
export class InsufficientDockerMemoryError extends DemoCommandError {
  constructor(profile: string, available: number, total: number, required: number) {
    super(
      `Docker has ${formatBytes(available)} of its ${formatBytes(total)} of memory free, and the \`${profile}\` profile needs ${formatBytes(required)}. ` +
        'Stop containers you do not need, raise the memory in Docker Desktop (Settings › Resources), or pick a smaller profile with --profile.',
    );
    this.name = 'InsufficientDockerMemoryError';
  }
}

/** A demo command requiring project configuration ran outside a demo project. */
export class DemoNotStartedError extends DemoCommandError {
  constructor(dir: string) {
    super(
      `${dir} is not in a demo project. Run the command in a project that \`noemata demo start\` created, or pass --project.`,
    );
    this.name = 'DemoNotStartedError';
  }
}

/** A k3d or kubectl command failed. The message identifies where to read its output. */
export class DemoToolError extends DemoCommandError {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'DemoToolError';
  }
}

/** The project's demo config file is not valid JSON or does not match its schema. */
export class InvalidDemoConfigError extends DemoCommandError {
  constructor(file: string, detail: string, options?: ErrorOptions) {
    super(`${file} is not a valid demo config: ${detail}`, options);
    this.name = 'InvalidDemoConfigError';
  }
}

/** ClickHouse in the cluster did not answer on its published HTTP port before the deadline. */
export class ClickHouseUnreachableError extends DemoCommandError {
  constructor(port: number) {
    super(
      `ClickHouse does not answer on localhost:${port}. ` +
        'Check the pods with `noemata demo status`, or run `noemata demo rm` and start again.',
    );
    this.name = 'ClickHouseUnreachableError';
  }
}

/** The demo's collector tables did not appear after deployment preparation. */
export class MissingTelemetryTablesError extends DemoCommandError {
  constructor(missing: readonly string[]) {
    super(
      `ClickHouse has no ${missing.join(', ')} table, which the demo's collectors write and do not create. ` +
        "A publication of the demo project creates the tables when the project's `collect.schema` is `noemata`, the default for its collector. " +
        'Run `noemata publish` for the demo project, then run `noemata demo start` again.',
    );
    this.name = 'MissingTelemetryTablesError';
  }
}

/** A query from the CLI returned an error from the demo's ClickHouse. */
export class DemoClickHouseQueryError extends DemoCommandError {
  constructor(url: string, body: string) {
    // ClickHouse appends advice on further lines of an error message.
    super(`ClickHouse at ${url} returned an error: ${body.split('\n')[0]!.trim()}`);
    this.name = 'DemoClickHouseQueryError';
  }
}

/** The `--clickhouse-url` URL conflicts with the existing demo's ClickHouse location. */
export class DemoClickHouseLocationError extends DemoCommandError {
  constructor(message: string) {
    super(message);
    this.name = 'DemoClickHouseLocationError';
  }
}

/** A ClickHouse Cloud API request returned an error response. */
export class ClickHouseCloudAPIError extends DemoCommandError {
  constructor(path: string, status: number, body: string) {
    super(`The ClickHouse Cloud API answered ${path} with HTTP ${status}: ${body.trim()}`);
    this.name = 'ClickHouseCloudAPIError';
  }
}
