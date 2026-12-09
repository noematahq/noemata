import type { GantryProduct } from '../config/gantry_config.ts';

/** Raised when a required external tool (mkcert) is missing or fails. */
export class ToolingError extends Error {
  readonly code = 'tooling_error';
  readonly tool: string;

  constructor(options: { tool: string; hint?: string; cause?: unknown }) {
    super(
      `Required tool "${options.tool}" failed or is not installed.${options.hint ? ` ${options.hint}` : ''}`,
      { cause: options.cause },
    );
    this.name = 'ToolingError';
    this.tool = options.tool;
  }

  static is(err: unknown): err is ToolingError {
    return err instanceof ToolingError;
  }
}

/** Raised when rebuilding a product's artifacts before `up` fails. */
export class ProductBuildError extends Error {
  readonly code = 'product_build_failed';
  readonly product: GantryProduct;

  constructor(options: { product: GantryProduct; detail: string; cause?: unknown }) {
    super(`${options.product} build failed (${options.detail})`, { cause: options.cause });
    this.name = 'ProductBuildError';
    this.product = options.product;
  }

  static is(err: unknown): err is ProductBuildError {
    return err instanceof ProductBuildError;
  }
}

/** Raised when a product does not become ready within its timeout. */
export class ProductReadinessError extends Error {
  readonly code = 'product_not_ready';
  readonly product: GantryProduct;

  constructor(options: { product: GantryProduct; detail: string; cause?: unknown }) {
    super(`${options.product} did not become ready: ${options.detail}`, { cause: options.cause });
    this.name = 'ProductReadinessError';
    this.product = options.product;
  }

  static is(err: unknown): err is ProductReadinessError {
    return err instanceof ProductReadinessError;
  }
}

/** A value of the project's `.env` that no dotenv quoting reads back unchanged. The value is not included. */
export class UnrepresentableEnvValueError extends Error {
  readonly key: string;

  constructor(key: string) {
    super(
      `The value of ${key} cannot be written to the Noemata project's .env: dotenv reads it back changed in single quotes, backticks and double quotes.`,
    );
    this.name = 'UnrepresentableEnvValueError';
    this.key = key;
  }

  static is(error: unknown): error is UnrepresentableEnvValueError {
    return error instanceof UnrepresentableEnvValueError;
  }
}
